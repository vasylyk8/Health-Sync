/**
 * Maps Suunto Cloud API v3 workouts and 24/7 sleep/recovery/daily data to §2a SourceWorkout & SourceDay rows.
 *
 * Key data-correctness rules:
 *   - Workouts:
 *     - `hrAvg = hrdata.workoutAvgHR ?? hrdata.avg`; `hrMax = hrdata.workoutMaxHR ?? hrdata.hrmax`.
 *       NEVER read `hrdata.max` (user profile max HR threshold setting, not workout max).
 *     - Calories (`en`): prefer FIT `session.totalCaloriesKcal` (`0 < v <= 100_000`); otherwise accept JSON
 *       `energyConsumption` ONLY when `0 < v <= 20_000` (kcal guard so joules cannot silently pass as kcal
 *       until verified on a live partner response).
 *     - Zero GPS routes, no ECG, no reproductive health, no glucose/insulin, no blood pressure, no medications.
 *   - 24/7 Daily (marked speculative until verified on live partner response):
 *     - Sleep: exclude naps (`IsNap`), assign to wake-up morning (`BedtimeEnd` fallback timestamp), keep longest sleep
 *       per day; seconds ÷ 60 -> `sleep*Min`; `AvgHRV` -> `hrvRmssd` (NEVER `hrv`); `HRMin` -> `suunto_sleep_hr_min_bpm`
 *       (NEVER `restingHr`); `MaxSpo2` normalized `<= 1 ? *100 : v`.
 *     - Recovery: latest sample per day; `Balance` normalized `<= 1 ? *100 : v` -> `suunto_recovery_balance_pct`.
 *     - Daily activity statistics: `stepcount` -> `steps`; `energyconsumption` (joules ÷ 4184) -> `suunto_daily_energy_kcal`
 *       (NEVER `activeKcal`, because daily energy includes basal calories).
 */
import type { SourceDay, SourceWorkout } from '../sources/store.js';
import type {
  SuuntoDailyActivitySample,
  SuuntoFitData,
  SuuntoRecoverySample,
  SuuntoSleepSample,
  SuuntoWorkoutSummary,
} from './types.js';

const MIN_TIME_MS = 946_684_800_000; // 2000-01-01T00:00:00Z
const MAX_DURATION_S = 14 * 86_400;
const MAX_DISTANCE_M = 5_000_000;
const MAX_JSON_WORKOUT_KCAL = 20_000;
const MAX_FIT_WORKOUT_KCAL = 100_000;
const JOULES_PER_KCAL = 4184;

const round = (v: number, decimals = 2): number => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pos = (v: unknown): number | null => {
  const n = fin(v);
  return n !== null && n > 0 ? n : null;
};
const nonNeg = (v: unknown): number | null => {
  const n = fin(v);
  return n !== null && n >= 0 ? n : null;
};

const INDOOR_ACTIVITY_IDS = new Set([12, 16, 17, 19, 23, 52, 53, 54, 58, 66, 82]);

/**
 * Suunto Cloud activityId -> Apple Health actName & snake_case sport.
 * Compiled from third-party open-source Suunto integrations (unverified against partner-only reference).
 */
const SUUNTO_ACTIVITY_MAP: Record<number, { actName: string; sport: string }> = {
  0:   { actName: 'Walking', sport: 'walking' },
  1:   { actName: 'Running', sport: 'running' },
  2:   { actName: 'Cycling', sport: 'cycling' },
  3:   { actName: 'Cross Country Skiing', sport: 'cross_country_skiing' },
  10:  { actName: 'Cycling', sport: 'mountain_biking' },
  11:  { actName: 'Hiking', sport: 'hiking' },
  12:  { actName: 'Skating Sports', sport: 'roller_skating' },
  13:  { actName: 'Paddling', sport: 'paddling' },
  14:  { actName: 'Golf', sport: 'golf' },
  15:  { actName: 'Other', sport: 'multisport' },
  16:  { actName: 'Traditional Strength Training', sport: 'circuit_training' },
  17:  { actName: 'Mixed Cardio', sport: 'aerobics' },
  18:  { actName: 'Hiking', sport: 'trekking' },
  19:  { actName: 'Climbing', sport: 'climbing' },
  20:  { actName: 'Gymnastics', sport: 'gymnastics' },
  21:  { actName: 'Swimming', sport: 'swimming' },
  22:  { actName: 'Running', sport: 'trail_running' },
  23:  { actName: 'Traditional Strength Training', sport: 'strength_training' },
  24:  { actName: 'Downhill Skiing', sport: 'alpine_skiing' },
  25:  { actName: 'Snowboarding', sport: 'snowboarding' },
  26:  { actName: 'Cross Country Skiing', sport: 'ski_touring' },
  27:  { actName: 'Cross Country Skiing', sport: 'telemark_skiing' },
  29:  { actName: 'Climbing', sport: 'mountaineering' },
  30:  { actName: 'Other', sport: 'orienteering' },
  31:  { actName: 'Paddle Sports', sport: 'stand_up_paddleboarding' },
  33:  { actName: 'Paddle Sports', sport: 'kayaking' },
  35:  { actName: 'Rowing', sport: 'rowing' },
  36:  { actName: 'Paddle Sports', sport: 'canoeing' },
  41:  { actName: 'Soccer', sport: 'soccer' },
  42:  { actName: 'Tennis', sport: 'tennis' },
  43:  { actName: 'Badminton', sport: 'badminton' },
  45:  { actName: 'Basketball', sport: 'basketball' },
  48:  { actName: 'Volleyball', sport: 'volleyball' },
  51:  { actName: 'Yoga', sport: 'yoga' },
  52:  { actName: 'Cycling', sport: 'indoor_cycling' },
  53:  { actName: 'Running', sport: 'treadmill_running' },
  54:  { actName: 'Elliptical', sport: 'cross_trainer' },
  56:  { actName: 'Dance', sport: 'dancing' },
  57:  { actName: 'Pilates', sport: 'pilates' },
  58:  { actName: 'Rowing', sport: 'indoor_rowing' },
  59:  { actName: 'Boxing', sport: 'boxing' },
  60:  { actName: 'Martial Arts', sport: 'martial_arts' },
  64:  { actName: 'Roller Skiing', sport: 'roller_skiing' },
  66:  { actName: 'Mixed Cardio', sport: 'hiit' },
  68:  { actName: 'Multisport', sport: 'triathlon' },
  74:  { actName: 'Cross Country Skiing', sport: 'nordic_walking' },
  81:  { actName: 'Stretching', sport: 'stretching' },
  82:  { actName: 'Mixed Cardio', sport: 'indoor_sports' },
  84:  { actName: 'Running', sport: 'obstacle_racing' },
  85:  { actName: 'Swimming', sport: 'open_water_swimming' },
  92:  { actName: 'Cycling', sport: 'commuting' },
  99:  { actName: 'Cycling', sport: 'gravel_cycling' },
  100: { actName: 'Cycling', sport: 'e_biking' },
};

const PROHIBITED_SPORT_RE = /ecg|electrocardiogram|blood|pressure|glucose|insulin|diabet|menstrua|pregnan|ovulat|fertile|medicat|drug|gps|lat|lon|lng|coord|email|phone|address/i;

function mapSuuntoSport(activityId?: number | null, activityName?: string | null): { actName: string; sport: string } {
  if (typeof activityId === 'number' && Number.isInteger(activityId) && SUUNTO_ACTIVITY_MAP[activityId]) {
    return SUUNTO_ACTIVITY_MAP[activityId]!;
  }
  const slug = typeof activityName === 'string'
    ? activityName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48)
    : '';
  if (slug && !PROHIBITED_SPORT_RE.test(slug)) {
    return { actName: 'Other', sport: slug };
  }
  return { actName: 'Other', sport: 'suunto_workout' };
}

function formatUtcOffset(minutes: unknown): string | undefined {
  const m = fin(minutes);
  if (m === null || !Number.isInteger(m) || m < -720 || m > 840) return undefined;
  const sign = m >= 0 ? '+' : '-';
  const abs = Math.abs(m);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

function sanitizeProviderId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64);
  if (!clean || clean === '.' || clean === '..') return null;
  return clean;
}

export function mapSuuntoWorkout(
  raw: SuuntoWorkoutSummary,
  fit: SuuntoFitData | null = null,
  nowMs = Date.now(),
): SourceWorkout | null {
  const providerId = sanitizeProviderId(raw.workoutKey);
  if (!providerId) return null;

  const maxMs = nowMs + 7 * 86_400_000;
  const startRaw = fin(raw.startTime) ?? fin(fit?.session?.startTimeMs);
  if (startRaw === null || startRaw < MIN_TIME_MS || startRaw > maxMs) return null;
  const s = Math.round(startRaw);

  const jsonDur = pos(raw.totalTime);
  const fitDur = pos(fit?.session?.durationSec) ?? pos(fit?.session?.elapsedSec);
  const rawDur = jsonDur ?? fitDur;
  const dur = rawDur !== null && rawDur <= MAX_DURATION_S ? round(rawDur, 2) : undefined;

  let e: number | undefined;
  const stopRaw = fin(raw.stopTime);
  if (stopRaw !== null && stopRaw >= s && stopRaw <= s + MAX_DURATION_S * 1000) {
    e = Math.round(stopRaw);
  } else if (fit?.session?.elapsedSec !== undefined) {
    e = s + Math.round(fit.session.elapsedSec * 1000);
  } else if (dur !== undefined) {
    e = s + Math.round(dur * 1000);
  } else {
    return null;
  }

  const distRaw = pos(raw.totalDistance) ?? pos(fit?.session?.distanceM);
  const dist = distRaw !== null && distRaw <= MAX_DISTANCE_M ? round(distRaw, 2) : undefined;

  let en: number | undefined;
  const fitKcal = pos(fit?.session?.totalCaloriesKcal);
  if (fitKcal !== null && fitKcal <= MAX_FIT_WORKOUT_KCAL) {
    en = round(fitKcal, 1);
  } else {
    const jsonKcal = pos(raw.energyConsumption);
    if (jsonKcal !== null && jsonKcal <= MAX_JSON_WORKOUT_KCAL) {
      en = round(jsonKcal, 1);
    }
  }

  const hrAvgRaw = fin(raw.hrdata?.workoutAvgHR) ?? fin(raw.hrdata?.avg) ?? fin(fit?.session?.avgHrBpm);
  const hrAvg = hrAvgRaw !== null && hrAvgRaw >= 20 && hrAvgRaw <= 260 ? round(hrAvgRaw, 1) : undefined;

  // NEVER read hrdata.max (user profile HRmax threshold, not workout peak).
  const hrMaxRaw = fin(raw.hrdata?.workoutMaxHR) ?? fin(raw.hrdata?.hrmax) ?? fin(fit?.session?.maxHrBpm);
  const hrMax = hrMaxRaw !== null && hrMaxRaw >= 20 && hrMaxRaw <= 260 ? round(hrMaxRaw, 1) : undefined;

  const { actName, sport } = mapSuuntoSport(raw.activityId, raw.activityName);
  const tz = formatUtcOffset(raw.timeOffsetInMinutes);

  const metrics: Record<string, number | string | boolean> = {};
  const ascent = nonNeg(raw.totalAscent) ?? nonNeg(fit?.session?.totalAscentM);
  if (ascent !== null && ascent <= 100_000) metrics.suunto_ascent_m = round(ascent, 1);
  const speed = pos(raw.avgSpeed) ?? pos(fit?.session?.avgSpeedMps);
  if (speed !== null && speed <= 100) metrics.suunto_speed_avg_mps = round(speed, 3);
  const power = pos(raw.avgPower) ?? pos(fit?.session?.avgPowerW);
  if (power !== null && power <= 5000) metrics.suunto_power_avg_w = round(power, 1);
  const cad = pos(raw.cadence);
  if (cad !== null && cad <= 300) metrics.suunto_cadence_avg = round(cad, 1);
  const tss = pos(raw.tss);
  if (tss !== null && tss <= 2000) metrics.suunto_tss = round(tss, 1);
  const epoc = pos(raw.peakEpoc);
  if (epoc !== null && epoc <= 1000) metrics.suunto_epoc = round(epoc, 1);
  const feel = fin(raw.feel);
  if (feel !== null && feel >= 1 && feel <= 5) metrics.suunto_feel = Math.round(feel);
  const recH = nonNeg(raw.recoveryTime);
  if (recH !== null && recH <= 500) metrics.suunto_recovery_time_h = round(recH, 1);
  if (fit && fit.pauseCount > 0) metrics.suunto_pauses = Math.min(1000, fit.pauseCount);
  if (typeof raw.activityId === 'number' && Number.isInteger(raw.activityId)) {
    metrics.suunto_activity_id = raw.activityId;
  }
  const indoor = raw.isIndoor === true || (typeof raw.activityId === 'number' && INDOOR_ACTIVITY_IDS.has(raw.activityId));
  if (indoor) metrics.suunto_indoor = true;

  const out: SourceWorkout = {
    providerId,
    s,
    e,
    actName,
    sport,
    ...(dur !== undefined ? { dur } : {}),
    ...(dist !== undefined ? { dist } : {}),
    ...(en !== undefined ? { en } : {}),
    ...(hrAvg !== undefined ? { hrAvg } : {}),
    ...(hrMax !== undefined ? { hrMax } : {}),
    ...(tz !== undefined ? { tz } : {}),
    ...(fit?.laps.length ? { laps: fit.laps } : {}),
    ...(Object.keys(metrics).length ? { metrics } : {}),
  };
  return out;
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Support seconds (< 1e11) or milliseconds
    const ms = raw < 1e11 ? raw * 1000 : raw;
    return ms >= MIN_TIME_MS ? ms : null;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw.trim());
    return Number.isFinite(ms) && ms >= MIN_TIME_MS ? ms : null;
  }
  return null;
}

function utcDayFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function ymdValid(raw: unknown, maxMs: number): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const ms = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(ms) || ms < MIN_TIME_MS || ms > maxMs) return null;
  return new Date(ms).toISOString().slice(0, 10) === v ? v : null;
}

function unwrapEntryData<T extends Record<string, unknown>>(sample: T): Record<string, unknown> {
  const ed = (sample as { entryData?: unknown }).entryData;
  if (ed && typeof ed === 'object' && !Array.isArray(ed)) {
    return { ...sample, ...(ed as Record<string, unknown>) };
  }
  return sample;
}

/**
 * Builds per-day §2a `SourceDay` rows from Suunto 24/7 sleep, recovery, and daily activity endpoints.
 * Speculative schemas are guarded with strict unit/range bounds.
 */
export function mapSuuntoDays(input: {
  sleep: SuuntoSleepSample[];
  recovery: SuuntoRecoverySample[];
  activity: SuuntoDailyActivitySample[];
  nowMs?: number;
}): SourceDay[] {
  const now = input.nowMs ?? Date.now();
  const maxMs = now + 7 * 86_400_000;
  const days = new Map<string, Record<string, number | string | boolean | null>>();
  const dayOf = (day: string) => {
    let m = days.get(day);
    if (!m) { m = {}; days.set(day, m); }
    return m;
  };

  // 1. Sleep (skip naps; night assigned to wake-up morning; longest session wins per morning).
  const bestSleep = new Map<string, { dur: number; s: Record<string, unknown> }>();
  for (const raw of input.sleep) {
    if (!raw || typeof raw !== 'object') continue;
    const s = unwrapEntryData(raw as unknown as Record<string, unknown>);
    if (s.IsNap === true || s.isNap === true) continue;
    const endMs = parseTimestampMs(s.BedtimeEnd ?? s.bedtimeEnd ?? s.timestamp ?? s.entryTime);
    if (endMs === null || endMs > maxMs) continue;
    const day = utcDayFromMs(endMs);
    const startMs = parseTimestampMs(s.BedtimeStart ?? s.bedtimeStart);
    const durSec = pos(s.SleepDuration ?? s.sleepDuration ?? s.Duration)
      ?? (startMs !== null && endMs > startMs ? (endMs - startMs) / 1000 : null);
    if (durSec === null || durSec > 24 * 3600) continue;
    const prev = bestSleep.get(day);
    if (!prev || durSec > prev.dur) bestSleep.set(day, { dur: durSec, s });
  }
  for (const [day, { s }] of bestSleep) {
    const m: Record<string, number> = {};
    const asleepSec = pos(s.SleepDuration ?? s.sleepDuration ?? s.Duration);
    if (asleepSec !== null && asleepSec <= 24 * 3600) m.sleepAsleepMin = round(asleepSec / 60, 1);
    const deepSec = nonNeg(s.DeepSleepDuration ?? s.deepSleepDuration);
    if (deepSec !== null && deepSec <= 24 * 3600) m.sleepDeepMin = round(deepSec / 60, 1);
    const lightSec = nonNeg(s.LightSleepDuration ?? s.lightSleepDuration);
    if (lightSec !== null && lightSec <= 24 * 3600) m.sleepCoreMin = round(lightSec / 60, 1);
    const remSec = nonNeg(s.REMSleepDuration ?? s.remSleepDuration);
    if (remSec !== null && remSec <= 24 * 3600) m.sleepRemMin = round(remSec / 60, 1);
    const awakeSec = nonNeg(s.AwakeDuration ?? s.awakeDuration);
    if (awakeSec !== null && awakeSec <= 24 * 3600) m.sleepAwakeMin = round(awakeSec / 60, 1);

    const hrv = pos(s.AvgHRV ?? s.avgHrv);
    if (hrv !== null && hrv <= 300) m.hrvRmssd = round(hrv, 1); // NEVER map to SDNN `hrv`

    const spo2Raw = pos(s.MaxSpo2 ?? s.maxSpo2);
    if (spo2Raw !== null) {
      const spo2Pct = spo2Raw <= 1 ? spo2Raw * 100 : spo2Raw;
      if (spo2Pct >= 50 && spo2Pct <= 100) m.spo2Max = round(spo2Pct, 1);
    }

    const hrAvg = pos(s.HRAvg ?? s.hrAvg);
    if (hrAvg !== null && hrAvg >= 20 && hrAvg <= 240) m.suunto_sleep_hr_avg_bpm = round(hrAvg, 1);
    const hrMin = pos(s.HRMin ?? s.hrMin);
    if (hrMin !== null && hrMin >= 20 && hrMin <= 240) m.suunto_sleep_hr_min_bpm = round(hrMin, 1); // NEVER restingHr
    const q = nonNeg(s.SleepQualityScore ?? s.sleepQualityScore);
    if (q !== null && q <= 100) m.suunto_sleep_quality_score = round(q, 0);
    const feel = nonNeg(s.Feeling ?? s.feeling);
    if (feel !== null && feel <= 10) m.suunto_sleep_feeling = round(feel, 1);

    if (Object.keys(m).length) Object.assign(dayOf(day), m);
  }

  // 2. Recovery (latest sample per UTC day)
  const sortedRecovery = input.recovery
    .map((raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const r = unwrapEntryData(raw as unknown as Record<string, unknown>);
      const ts = parseTimestampMs(r.timestamp ?? r.entryTime);
      return ts !== null && ts <= maxMs ? { ts, r } : null;
    })
    .filter((x): x is { ts: number; r: Record<string, unknown> } => x !== null)
    .sort((a, b) => a.ts - b.ts);
  for (const { ts, r } of sortedRecovery) {
    const day = utcDayFromMs(ts);
    const balRaw = nonNeg(r.Balance ?? r.balance);
    if (balRaw !== null) {
      const balPct = balRaw <= 1 ? balRaw * 100 : balRaw;
      if (balPct <= 100) dayOf(day).suunto_recovery_balance_pct = round(balPct, 1);
    }
    const stressRaw = r.StressState ?? r.stressState;
    const stressNum = nonNeg(stressRaw);
    if (stressNum !== null && stressNum <= 10) {
      dayOf(day).suunto_stress_state = round(stressNum, 1);
    } else if (typeof stressRaw === 'string' && stressRaw.trim() && stressRaw.trim().length <= 32 && !PROHIBITED_SPORT_RE.test(stressRaw)) {
      dayOf(day).suunto_stress_state = stressRaw.trim();
    }
  }

  // 3. Daily activity statistics (steps + total daily energy joules ÷ 4184 -> suunto_daily_energy_kcal)
  for (const raw of input.activity) {
    if (!raw || typeof raw !== 'object') continue;
    const a = unwrapEntryData(raw as unknown as Record<string, unknown>);
    let day = ymdValid(a.date ?? a.day, maxMs);
    if (!day) {
      const ts = parseTimestampMs(a.timestamp);
      if (ts !== null && ts <= maxMs) day = utcDayFromMs(ts);
    }
    if (!day) continue;
    const steps = nonNeg(a.stepcount ?? a.stepCount);
    if (steps !== null && steps <= 200_000) dayOf(day).steps = Math.round(steps);
    const energyJ = nonNeg(a.energyconsumption ?? a.energyConsumption);
    if (energyJ !== null) {
      const kcal = energyJ / JOULES_PER_KCAL;
      if (kcal <= 30_000) dayOf(day).suunto_daily_energy_kcal = round(kcal, 1);
    }
  }

  return [...days.entries()]
    .filter(([, m]) => Object.keys(m).length > 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, m]) => ({ day, m }));
}
