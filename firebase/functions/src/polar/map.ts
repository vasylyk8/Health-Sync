/**
 * Pure mappers from Polar AccessLink v4 & v3 responses to KROK's SourceWorkout and SourceDay shapes
 * (docs/DATA_CONTRACT.md, "Other services read directly" & "Polar").
 *
 * Data-correctness rules:
 * - RMSSD is always `hrvRmssd`, never `hrv` (Apple Health's `hrv` is SDNN).
 * - Sleep and Nightly Recharge are dated by the morning they end (`sleepDate` / `sleepResultDate`).
 * - Polar v4 `activitiesPerDevice` step samples NEVER sum across devices: deduplicate overlapping time
 *   buckets within each device (max per minute), then pick one device (most active step minutes; tie-break
 *   highest step total, then lexicographically smallest deviceId).
 * - Never map ECG, profile/email, reproductive health, glucose, insulin, blood pressure or medications.
 */
import type { SourceDay, SourceWorkout } from '../sources/store.js';

const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** Parses ISO 8601 duration (e.g. "PT1H23M45.5S" or "PT3600S") into seconds, or numeric seconds. */
export function parseIsoDurationSec(v: unknown): number | null {
  const n = num(v);
  if (n !== null) return n;
  if (typeof v !== 'string') return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(v.trim());
  if (!m) return null;
  const d = Number(m[1] ?? 0), h = Number(m[2] ?? 0), min = Number(m[3] ?? 0), s = Number(m[4] ?? 0);
  if (!Number.isFinite(d + h + min + s)) return null;
  return d * 86_400 + h * 3600 + min * 60 + s;
}

/** Parses a Polar timestamp into UTC epoch ms, applying timezoneOffsetMinutes if the string has no offset. */
export function parsePolarTime(iso: unknown, tzOffsetMinutes?: number | null): number | null {
  const s = str(iso);
  if (!s) return null;
  const hasZone = /([Zz]|[+-]\d{2}:?\d{2})$/.test(s);
  if (hasZone) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }
  const base = Date.parse(`${s}Z`);
  if (!Number.isFinite(base)) return null;
  const off = typeof tzOffsetMinutes === 'number' && Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes : 0;
  return base - off * 60_000;
}

/** Sanitizes a Polar id to fit EXT_ID_RE (`[0-9A-Za-z._-]{1,64}`). */
export function sanitizePolarId(raw: unknown): string | null {
  const s = typeof raw === 'number' ? String(raw) : str(raw);
  if (!s) return null;
  const clean = s.replace(/[^0-9A-Za-z._-]/g, '_').slice(0, 64);
  return clean.length > 0 ? clean : null;
}

/** Maps a Polar sport name (e.g. "RUNNING", "TRAIL_RUNNING", "STRENGTH_TRAINING") to Apple Health actName. */
export function mapSportToApple(polarSport: string | null | undefined): string {
  const s = (polarSport ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!s) return 'Other';
  if (/TRAIL_RUN|TREADMILL_RUN|TRACK.*RUN|ROAD_RUN|ULTRA_RUN|RUNNING|JOGGING/.test(s)) return 'Running';
  if (/HIKING|TREKKING|BACKPACKING/.test(s)) return 'Hiking';
  if (/WALKING|NORDIC_WALK/.test(s)) return 'Walking';
  if (/CYCLING|BIKING|MOUNTAIN_BIK|ROAD_BIK|INDOOR_CYCL|SPINNING|GRAVEL/.test(s)) return 'Cycling';
  if (/SWIMMING|OPEN_WATER|POOL_SWIM/.test(s)) return 'Swimming';
  if (/STRENGTH|WEIGHT|BODYBUILDING|KETTLEBELL/.test(s)) return 'Traditional Strength Training';
  if (/FUNCTIONAL|CROSSFIT|BOOTCAMP|CIRCUIT|HIIT/.test(s)) return 'Functional Strength Training';
  if (/CORE|ABS/.test(s)) return 'Core Training';
  if (/CROSS_COUNTRY_SKI|XC_SKI/.test(s)) return 'Cross Country Skiing';
  if (/DOWNHILL_SKI|ALPINE_SKI|BACKCOUNTRY_SKI/.test(s)) return 'Downhill Skiing';
  if (/SNOWBOARD/.test(s)) return 'Snowboarding';
  if (/ROWING|INDOOR_ROW/.test(s)) return 'Rowing';
  if (/ELLIPTICAL/.test(s)) return 'Elliptical';
  if (/STAIR|STEP/.test(s)) return 'Stair Climbing';
  if (/YOGA/.test(s)) return 'Yoga';
  if (/PILATES/.test(s)) return 'Pilates';
  if (/TENNIS/.test(s)) return 'Tennis';
  if (/BADMINTON/.test(s)) return 'Badminton';
  if (/SQUASH/.test(s)) return 'Squash';
  if (/SOCCER|FOOTBALL/.test(s)) return 'Soccer';
  if (/BASKETBALL/.test(s)) return 'Basketball';
  if (/CLIMBING|BOULDER/.test(s)) return 'Climbing';
  if (/SKATING|ICE_SKAT|INLINE_SKAT|ROLLER/.test(s)) return 'Skating Sports';
  if (/PADDL|KAYAK|CANOE|SUP/.test(s)) return 'Paddle Sports';
  if (/DANC/.test(s)) return 'Dance';
  if (/BOXING|KICKBOX/.test(s)) return 'Boxing';
  if (/MARTIAL/.test(s)) return 'Martial Arts';
  if (/GOLF/.test(s)) return 'Golf';
  if (/TRIATHLON|DUATHLON|MULTISPORT/.test(s)) return 'Swim Bike Run';
  return 'Other';
}

const round = (v: number, places = 2) => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};

/** Maps one Polar v4 training session to KROK's SourceWorkout. */
export function mapV4Session(raw: Record<string, unknown>, sportsById: Map<string, string>): SourceWorkout | null {
  const idObj = raw.identifier as { id?: unknown } | undefined;
  const providerId = sanitizePolarId(idObj?.id ?? raw.id);
  if (!providerId) return null;

  const tzOffset = num(raw.timezoneOffsetMinutes);
  const s = parsePolarTime(raw.startTime, tzOffset);
  if (s === null) return null;
  const durMs = num(raw.durationMillis);
  const stopMs = parsePolarTime(raw.stopTime, tzOffset);
  const e = stopMs !== null && stopMs >= s ? stopMs : durMs !== null && durMs >= 0 ? s + Math.round(durMs) : s;
  const dur = durMs !== null && durMs >= 0 ? round(durMs / 1000, 1) : round((e - s) / 1000, 1);

  const sportObj = raw.sport as { id?: unknown; name?: unknown } | undefined;
  const sportId = str(sportObj?.id) ?? (typeof sportObj?.id === 'number' ? String(sportObj.id) : null);
  const sportName = str(sportObj?.name) ?? (sportId ? sportsById.get(sportId) : null) ?? str(raw.name) ?? 'Other';
  const actName = mapSportToApple(sportName);

  const product = raw.product as { modelName?: unknown } | undefined;
  const device = str(product?.modelName) ?? null;

  const dist = num(raw.distanceMeters);
  const en = num(raw.calories);
  const hrAvg = num(raw.hrAvg);
  const hrMax = num(raw.hrMax);

  const metrics: Record<string, number | string | boolean | null> = {};
  const putM = (k: string, v: number | string | null) => { if (v !== null) metrics[k] = v; };
  putM('polar_training_load', num(raw.trainingLoad));
  putM('polar_training_benefit', str(raw.trainingBenefit));
  const recMs = num(raw.recoveryTimeMillis);
  if (recMs !== null && recMs > 0) metrics.polar_recovery_time_min = round(recMs / 60_000, 1);

  const tlr = raw.trainingLoadReport as Record<string, unknown> | undefined;
  if (tlr && typeof tlr === 'object') {
    putM('polar_cardio_load', num(tlr.cardioLoad));
    putM('polar_muscle_load', num(tlr.muscleLoad));
    putM('polar_perceived_load', num(tlr.perceivedLoad));
    putM('polar_session_rpe', str(tlr.sessionRpe));
  }

  const laps: Record<string, unknown>[] = [];
  const sets: Record<string, unknown>[] = [];
  let ascentTotal = 0, descentTotal = 0, hasAscent = false, hasDescent = false;

  const exercises = Array.isArray(raw.exercises) ? raw.exercises : [];
  for (const ex of exercises) {
    if (!ex || typeof ex !== 'object') continue;
    const eo = ex as Record<string, unknown>;
    const ri = num(eo.runningIndex);
    if (ri !== null && metrics.polar_running_index === undefined) metrics.polar_running_index = ri;
    const asc = num(eo.ascentMeters);
    if (asc !== null) { ascentTotal += asc; hasAscent = true; }
    const desc = num(eo.descentMeters);
    if (desc !== null) { descentTotal += desc; hasDescent = true; }

    const exTlr = eo.trainingLoadReport as Record<string, unknown> | undefined;
    if (exTlr && typeof exTlr === 'object') {
      if (metrics.polar_cardio_load === undefined) putM('polar_cardio_load', num(exTlr.cardioLoad));
      if (metrics.polar_muscle_load === undefined) putM('polar_muscle_load', num(exTlr.muscleLoad));
      if (metrics.polar_perceived_load === undefined) putM('polar_perceived_load', num(exTlr.perceivedLoad));
    }

    const rawLaps = Array.isArray((eo.laps as { laps?: unknown } | undefined)?.laps)
      ? (eo.laps as { laps: unknown[] }).laps
      : Array.isArray(eo.laps) ? eo.laps : [];
    for (const lap of rawLaps) {
      if (!lap || typeof lap !== 'object') continue;
      const lo = lap as Record<string, unknown>;
      const lapDurMs = num(lo.durationMillis);
      const lapDist = num(lo.distanceMeters);
      const lapStats = (lo.statistics as Record<string, unknown> | undefined) ?? lo;
      const lapHrAvg = num(lapStats.hrAvg ?? (lapStats.heartRate as { avg?: unknown } | undefined)?.avg);
      const lapHrMax = num(lapStats.hrMax ?? (lapStats.heartRate as { max?: unknown } | undefined)?.max);
      const item: Record<string, unknown> = {};
      if (lapDurMs !== null) item.durationSec = round(lapDurMs / 1000, 1);
      if (lapDist !== null) item.distanceM = round(lapDist, 1);
      if (lapHrAvg !== null) item.hrAvgBpm = round(lapHrAvg, 1);
      if (lapHrMax !== null) item.hrMaxBpm = round(lapHrMax, 1);
      if (Object.keys(item).length) laps.push(item);
    }

    const strength = eo.strengthTrainingResults as { completedRounds?: unknown } | undefined;
    const rounds = Array.isArray(strength?.completedRounds) ? strength.completedRounds : [];
    for (const r of rounds) {
      if (!r || typeof r !== 'object') continue;
      const rSets = Array.isArray((r as { completedSets?: unknown }).completedSets) ? (r as { completedSets: unknown[] }).completedSets : [];
      for (const st of rSets) {
        if (!st || typeof st !== 'object') continue;
        const so = st as Record<string, unknown>;
        const item: Record<string, unknown> = {};
        const name = str(so.exerciseName ?? so.name);
        if (name) item.exercise = name;
        const setType = str(so.setType);
        if (setType) item.setType = setType;
        const reps = num(so.repetitions ?? so.reps);
        if (reps !== null) item.reps = reps;
        const wt = num(so.weightKg ?? so.resistanceKg ?? so.weight);
        if (wt !== null) item.weightKg = round(wt, 2);
        const sDurMs = num(so.durationMillis);
        if (sDurMs !== null) item.durationSec = round(sDurMs / 1000, 1);
        if (Object.keys(item).length) sets.push(item);
      }
    }
  }

  if (hasAscent) metrics.polar_ascent_m = round(ascentTotal, 1);
  if (hasDescent) metrics.polar_descent_m = round(descentTotal, 1);

  return {
    providerId, s, e, actName, sport: sportName, dur,
    dist: dist !== null ? round(dist, 1) : null,
    en: en !== null ? round(en, 1) : null,
    hrAvg: hrAvg !== null ? round(hrAvg, 1) : null,
    hrMax: hrMax !== null ? round(hrMax, 1) : null,
    device,
    ...(laps.length ? { laps } : {}),
    ...(sets.length ? { sets } : {}),
    ...(Object.keys(metrics).length ? { metrics } : {}),
  };
}

/** Maps one Polar v3 exercise (/v3/exercises) to KROK's SourceWorkout (used when v4 is not connected). */
export function mapV3Exercise(raw: Record<string, unknown>): SourceWorkout | null {
  const providerId = sanitizePolarId(raw.id);
  if (!providerId) return null;
  const tzOffset = num(raw.start_time_utc_offset);
  const s = parsePolarTime(raw.start_time, tzOffset);
  if (s === null) return null;
  const dur = parseIsoDurationSec(raw.duration);
  const e = dur !== null && dur >= 0 ? s + Math.round(dur * 1000) : s;

  const sportName = str(raw.detailed_sport_info) ?? str(raw.sport) ?? 'Other';
  const actName = mapSportToApple(sportName);
  const hr = raw.heart_rate as { average?: unknown; maximum?: unknown } | undefined;
  const metrics: Record<string, number | string | boolean | null> = {};
  const load = num(raw.training_load);
  if (load !== null) metrics.polar_training_load = load;
  const loadPro = raw.training_load_pro as Record<string, unknown> | undefined;
  if (loadPro && typeof loadPro === 'object') {
    const cl = num(loadPro['cardio-load']);
    const ml = num(loadPro['muscle-load']);
    const pl = num(loadPro['perceived-load']);
    if (cl !== null) metrics.polar_cardio_load = cl;
    if (ml !== null) metrics.polar_muscle_load = ml;
    if (pl !== null) metrics.polar_perceived_load = pl;
  }
  const ri = num(raw.running_index);
  if (ri !== null) metrics.polar_running_index = ri;

  return {
    providerId, s, e, actName, sport: sportName,
    dur: dur !== null ? round(dur, 1) : null,
    dist: num(raw.distance) !== null ? round(num(raw.distance)!, 1) : null,
    en: num(raw.calories) !== null ? round(num(raw.calories)!, 1) : null,
    hrAvg: num(hr?.average) !== null ? round(num(hr?.average)!, 1) : null,
    hrMax: num(hr?.maximum) !== null ? round(num(hr?.maximum)!, 1) : null,
    device: str(raw.device),
    ...(Object.keys(metrics).length ? { metrics } : {}),
  };
}

/** Parses HH:MM:SS into seconds since midnight. */
function parseClockSec(t: string | null): number | null {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(t);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]), sec = Number(m[3] ?? 0);
  if (h > 23 || min > 59 || sec > 59) return null;
  return h * 3600 + min * 60 + sec;
}

/**
 * Selects Polar daily steps from v4 `activitiesPerDevice` without ever summing across devices.
 * Within each device, overlapping minute buckets are deduplicated by taking the max per minute.
 * Across devices, picks the one device with the most active step minutes (tie-break: highest step
 * total, then lexicographically smallest deviceId).
 */
export function selectPolarDaySteps(activitiesPerDevice: unknown): number | null {
  if (!Array.isArray(activitiesPerDevice) || !activitiesPerDevice.length) return null;
  const byDevice = new Map<string, Map<number, number>>();
  for (let i = 0; i < activitiesPerDevice.length; i++) {
    const entry = activitiesPerDevice[i];
    if (!entry || typeof entry !== 'object') continue;
    const o = entry as Record<string, unknown>;
    const devId = str((o.deviceReference as { deviceId?: unknown } | undefined)?.deviceId) ?? `device_${i}`;
    let buckets = byDevice.get(devId);
    if (!buckets) { buckets = new Map<number, number>(); byDevice.set(devId, buckets); }
    const samplesList = Array.isArray(o.activitySamples) ? o.activitySamples : [];
    for (const sample of samplesList) {
      if (!sample || typeof sample !== 'object') continue;
      const stepSamples = (sample as { stepSamples?: unknown }).stepSamples as Record<string, unknown> | undefined;
      if (!stepSamples || !Array.isArray(stepSamples.steps)) continue;
      const startSec = parseClockSec(str(stepSamples.startTime)) ?? 0;
      const intervalMs = num(stepSamples.interval) ?? 60_000;
      const stepMin = Math.max(1, Math.round(intervalMs / 60_000));
      const baseMin = Math.floor(startSec / 60);
      for (let j = 0; j < stepSamples.steps.length; j++) {
        const val = num(stepSamples.steps[j]);
        if (val === null || val < 0) continue;
        const minuteKey = baseMin + j * stepMin;
        const prev = buckets.get(minuteKey);
        if (prev === undefined || val > prev) buckets.set(minuteKey, val);
      }
    }
  }
  let best: { devId: string; activeMinutes: number; total: number } | null = null;
  for (const [devId, buckets] of byDevice) {
    if (!buckets.size) continue;
    let activeMinutes = 0, total = 0;
    for (const v of buckets.values()) {
      total += v;
      if (v > 0) activeMinutes++;
    }
    if (!best
      || activeMinutes > best.activeMinutes
      || (activeMinutes === best.activeMinutes && total > best.total)
      || (activeMinutes === best.activeMinutes && total === best.total && devId < best.devId)) {
      best = { devId, activeMinutes, total };
    }
  }
  return best ? Math.round(best.total) : null;
}

export interface PolarDailyInputs {
  v4Sleeps?: Record<string, unknown>[];
  v4Recharge?: Record<string, unknown>[];
  v4Activities?: Record<string, unknown>[];
  v4Calendar?: Record<string, unknown>[];
  v4Temps?: Record<string, unknown>[];
  v3Sleeps?: Record<string, unknown>[];
  v3Recharge?: Record<string, unknown>[];
  v3Activities?: Record<string, unknown>[];
  v3CardioLoad?: Record<string, unknown>[];
  v3Alertness?: Record<string, unknown>[];
  v3Bedtime?: Record<string, unknown>[];
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const d = s.slice(0, 10);
  return ISO_DAY.test(d) ? d : null;
};

/**
 * Merges all fetched Polar v4 and v3 daily endpoints into one SourceDay per local date.
 * v4 takes precedence for sleep/recharge/steps/body/temp; v3 enriches with Cardio Load and SleepWise,
 * and fills sleep/recharge/steps on days where v4 had none (e.g. when only Live sync is connected).
 */
export function mergePolarDays(inp: PolarDailyInputs): SourceDay[] {
  const byDay = new Map<string, Record<string, number | string | boolean | null>>();
  const ensure = (day: string) => {
    let m = byDay.get(day);
    if (!m) { m = {}; byDay.set(day, m); }
    return m;
  };
  const set = (m: Record<string, number | string | boolean | null>, k: string, v: number | string | null, overwrite = true) => {
    if (v === null) return;
    if (overwrite || m[k] === undefined) m[k] = v;
  };

  // 1. v4 Sleeps (dated by sleepDate = morning sleep ends)
  for (const s of inp.v4Sleeps ?? []) {
    const day = dayOf(s.sleepDate);
    if (!day) continue;
    const m = ensure(day);
    const ev = s.sleepEvaluation as Record<string, unknown> | undefined;
    if (ev && typeof ev === 'object') {
      const asleepSec = parseIsoDurationSec(ev.asleepDuration);
      if (asleepSec !== null && asleepSec > 0) set(m, 'sleepAsleepMin', round(asleepSec / 60, 1));
      const phases = ev.phaseDurations as Record<string, unknown> | undefined;
      if (phases && typeof phases === 'object') {
        const deep = parseIsoDurationSec(phases.deep);
        const rem = parseIsoDurationSec(phases.rem);
        const light = parseIsoDurationSec(phases.light);
        const wake = parseIsoDurationSec(phases.wake);
        if (deep !== null) set(m, 'sleepDeepMin', round(deep / 60, 1));
        if (rem !== null) set(m, 'sleepRemMin', round(rem / 60, 1));
        if (light !== null) set(m, 'sleepCoreMin', round(light / 60, 1));
        if (wake !== null) set(m, 'sleepAwakeMin', round(wake / 60, 1));
      }
      const analysis = ev.analysis as Record<string, unknown> | undefined;
      if (analysis && typeof analysis === 'object') {
        const eff = num(analysis.efficiencyPercent);
        const cont = num(analysis.continuityIndex);
        if (eff !== null) set(m, 'polar_sleep_efficiency_pct', round(eff, 1));
        if (cont !== null) set(m, 'polar_sleep_continuity', round(cont, 2));
      }
    }
    const sc = s.sleepScore as Record<string, unknown> | undefined;
    if (sc && typeof sc === 'object') {
      const score = num(sc.sleepScore);
      if (score !== null) set(m, 'polar_sleep_score', round(score, 1));
    }
  }

  // 2. v4 Nightly Recharge (RMSSD -> hrvRmssd, never hrv!)
  for (const r of inp.v4Recharge ?? []) {
    const day = dayOf(r.sleepResultDate);
    if (!day) continue;
    const m = ensure(day);
    const rmssd = num(r.meanNightlyRecoveryRmssd);
    if (rmssd !== null && rmssd > 0) set(m, 'hrvRmssd', round(rmssd, 1));
    const rri = num(r.meanNightlyRecoveryRri);
    if (rri !== null && rri > 0) set(m, 'polar_nightly_rri_ms', round(rri, 1));
    const respMs = num(r.meanNightlyRecoveryRespirationInterval);
    if (respMs !== null && respMs > 0) set(m, 'respiratoryRate', round(60_000 / respMs, 1));
    const ans = num(r.ansStatus);
    if (ans !== null) set(m, 'polar_ans_status', round(ans, 2));
    set(m, 'polar_ans_rate', num(r.ansRate));
    set(m, 'polar_recovery_indicator', num(r.recoveryIndicator));
    set(m, 'polar_recovery_indicator_sub_level', num(r.recoveryIndicatorSubLevel));
  }

  // 3. v4 Daily Activity (single-device step selection)
  for (const a of inp.v4Activities ?? []) {
    const day = dayOf(a.date);
    if (!day) continue;
    const steps = selectPolarDaySteps(a.activitiesPerDevice);
    if (steps !== null) {
      const m = ensure(day);
      set(m, 'steps', steps);
    }
  }

  // 4. v4 Calendar (weight + physicalInformation; latest entry of the day wins)
  for (const entry of inp.v4Calendar ?? []) {
    const wt = entry.weight as Record<string, unknown> | undefined;
    if (wt && typeof wt === 'object') {
      const day = dayOf(wt.dateTime);
      const val = num(wt.value);
      if (day && val !== null && val > 0) set(ensure(day), 'bodyMassKg', round(val, 2));
    }
    const pi = entry.physicalInformation as Record<string, unknown> | undefined;
    if (pi && typeof pi === 'object') {
      const day = dayOf(pi.dateTime);
      if (!day) continue;
      const m = ensure(day);
      const w = num(pi.weight);
      if (w !== null && w > 0) set(m, 'bodyMassKg', round(w, 2));
      const rhr = num(pi.restingHeartRate);
      if (rhr !== null && rhr > 0) set(m, 'restingHr', round(rhr, 1));
      const vo2 = num(pi.vo2Max);
      if (vo2 !== null && vo2 > 0) set(m, 'vo2max', round(vo2, 1));
      const maxHr = num(pi.maximumHeartRate);
      if (maxHr !== null && maxHr > 0) set(m, 'polar_max_hr_bpm', round(maxHr, 1));
      const aer = num(pi.aerobicThreshold);
      if (aer !== null && aer > 0) set(m, 'polar_aerobic_threshold_bpm', round(aer, 1));
      const ana = num(pi.anaerobicThreshold);
      if (ana !== null && ana > 0) set(m, 'polar_anaerobic_threshold_bpm', round(ana, 1));
      const ftp = num(pi.functionalThresholdPower);
      if (ftp !== null && ftp > 0) set(m, 'polar_ftp_w', round(ftp, 1));
    }
  }

  // 5. v4 Temperature Measurements (mean sleep skin/body temperature per morning date)
  const tempByDay = new Map<string, number[]>();
  for (const p of inp.v4Temps ?? []) {
    const day = dayOf(p.stopTime) ?? dayOf(p.startTime);
    if (!day) continue;
    const samples = Array.isArray(p.temperatureMeasurementSamples) ? p.temperatureMeasurementSamples : [];
    for (const s of samples) {
      const c = num((s as { temperatureCelsius?: unknown } | null)?.temperatureCelsius);
      if (c !== null && c > 20 && c < 45) tempByDay.set(day, [...(tempByDay.get(day) ?? []), c]);
    }
  }
  for (const [day, vals] of tempByDay) {
    if (!vals.length) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    set(ensure(day), 'polar_skin_temp_c', round(mean, 2));
  }

  // 6. v3 Cardio Load (v3-only daily metrics)
  for (const c of inp.v3CardioLoad ?? []) {
    const day = dayOf(c.date);
    if (!day) continue;
    const m = ensure(day);
    const load = num(c.cardio_load);
    const ratio = num(c.cardio_load_ratio);
    const strain = num(c.strain);
    const tol = num(c.tolerance);
    if (load !== null) set(m, 'polar_cardio_load', round(load, 2));
    if (ratio !== null) set(m, 'polar_cardio_load_ratio', round(ratio, 2));
    if (strain !== null) set(m, 'polar_cardio_strain', round(strain, 2));
    if (tol !== null) set(m, 'polar_cardio_tolerance', round(tol, 2));
    set(m, 'polar_cardio_load_status', str(c.cardio_load_status));
  }

  // 7. v3 SleepWise Alertness & Circadian Bedtime (v3-only daily metrics)
  for (const a of inp.v3Alertness ?? []) {
    const day = dayOf(a.period_start_time ?? a.sleep_period_start_time);
    if (!day) continue;
    const m = ensure(day);
    const grade = num(a.grade);
    if (grade !== null) set(m, 'polar_sleepwise_grade', round(grade, 2));
    set(m, 'polar_sleepwise_grade_class', str(a.grade_classification));
  }
  for (const b of inp.v3Bedtime ?? []) {
    const day = dayOf(b.period_start_time ?? b.preferred_sleep_period_start_time);
    if (!day) continue;
    const m = ensure(day);
    set(m, 'polar_sleepwise_bedtime_start', str(b.preferred_sleep_period_start_time));
    set(m, 'polar_sleepwise_bedtime_end', str(b.preferred_sleep_period_end_time));
    set(m, 'polar_sleepwise_quality', str(b.quality));
  }

  // 8. v3 fallback for sleep / Nightly Recharge / activity (fills days without v4 data)
  for (const s of inp.v3Sleeps ?? []) {
    const day = dayOf(s.date);
    if (!day) continue;
    const m = ensure(day);
    const deep = num(s.deep_sleep);
    const rem = num(s.rem_sleep);
    const light = num(s.light_sleep);
    const awake = num(s.total_interruption_duration);
    if (deep !== null) set(m, 'sleepDeepMin', round(deep / 60, 1), false);
    if (rem !== null) set(m, 'sleepRemMin', round(rem / 60, 1), false);
    if (light !== null) set(m, 'sleepCoreMin', round(light / 60, 1), false);
    if (awake !== null) set(m, 'sleepAwakeMin', round(awake / 60, 1), false);
    if (deep !== null && rem !== null && light !== null) set(m, 'sleepAsleepMin', round((deep + rem + light) / 60, 1), false);
    const score = num(s.sleep_score);
    if (score !== null) set(m, 'polar_sleep_score', round(score, 1), false);
    const cont = num(s.continuity);
    if (cont !== null) set(m, 'polar_sleep_continuity', round(cont, 2), false);
  }
  for (const r of inp.v3Recharge ?? []) {
    const day = dayOf(r.date);
    if (!day) continue;
    const m = ensure(day);
    const rmssd = num(r.heart_rate_variability_avg);
    if (rmssd !== null && rmssd > 0) set(m, 'hrvRmssd', round(rmssd, 1), false);
    const bbi = num(r.beat_to_beat_avg);
    if (bbi !== null && bbi > 0) set(m, 'polar_nightly_rri_ms', round(bbi, 1), false);
    const resp = num(r.breathing_rate_avg);
    if (resp !== null && resp > 0) set(m, 'respiratoryRate', round(resp, 1), false);
    const ans = num(r.ans_charge);
    if (ans !== null) set(m, 'polar_ans_status', round(ans, 2), false);
    set(m, 'polar_nightly_recharge_status', num(r.nightly_recharge_status), false);
  }
  for (const a of inp.v3Activities ?? []) {
    const day = dayOf(a.date ?? a.start_time);
    if (!day) continue;
    const steps = num(a.steps ?? a.active_steps);
    if (steps !== null && steps >= 0) set(ensure(day), 'steps', Math.round(steps), false);
  }

  return [...byDay.entries()]
    .filter(([, m]) => Object.keys(m).length > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, m]) => ({ day, m }));
}
