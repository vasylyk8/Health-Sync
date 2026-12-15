/**
 * Maps Withings API responses to KROK's §2a SourceDay and SourceWorkout shapes (docs/integrations/plans/withings.md).
 *
 * Key rules:
 * - Strictly allowlisted measure types only; blood pressure (9, 10), ECG (135-139), glucose (182), reproductive
 *   health and medications are NEVER mapped or stored even if ever present in a response.
 * - Withings measure value = value * 10^unit (rounded to sensible precision to avoid float noise).
 * - Sleep durations arrive in seconds and are converted to minutes for KROK's sleep*Min fields.
 * - Nightly sleep belongs to `series.date` (the morning it ends); if multiple summaries exist on the same morning,
 *   the longest sleep session wins.
 * - Every metric uses KROK's name only when meaning and unit are identical; Withings-specific metrics use `withings_*`
 *   with the unit in the key name.
 */
import type { SourceDay, SourceWorkout } from '../sources/store.js';
import type { WithingsActivity, WithingsMeasureGroup, WithingsSleepSummary, WithingsWorkout } from './client.js';

const round = (v: number, decimals = 2): number => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};
const pos = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const nonNeg = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Validates an IANA timezone string so bad values never enter storage. */
export function validTz(tz: string | null | undefined): string | null {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return null;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** Formats a Unix-seconds timestamp as YYYY-MM-DD in the given IANA timezone (falling back to UTC). */
export function localDayFromEpochSec(epochSec: number, tz: string | null | undefined): string {
  const safeTz = validTz(tz) ?? 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epochSec * 1000));
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

/** Explicit allowlist mapping Withings meastype -> KROK daily metric key + rounding decimals. */
const MEASTYPE_MAP: Record<number, { key: string; decimals: number }> = {
  1:   { key: 'bodyMassKg', decimals: 2 },
  4:   { key: 'heightM', decimals: 3 },
  5:   { key: 'leanMassKg', decimals: 2 },
  6:   { key: 'bodyFatPct', decimals: 2 },
  8:   { key: 'withings_fat_mass_kg', decimals: 2 },
  11:  { key: 'withings_pulse_bpm', decimals: 1 },
  12:  { key: 'bodyTempC', decimals: 2 },
  54:  { key: 'spo2Avg', decimals: 1 },
  71:  { key: 'bodyTempC', decimals: 2 },
  73:  { key: 'withings_skin_temp_c', decimals: 2 },
  76:  { key: 'withings_muscle_mass_kg', decimals: 2 },
  77:  { key: 'withings_hydration_kg', decimals: 2 },
  88:  { key: 'withings_bone_mass_kg', decimals: 2 },
  91:  { key: 'withings_pwv_mps', decimals: 2 },
  123: { key: 'vo2max', decimals: 1 },
  155: { key: 'withings_vascular_age_yr', decimals: 1 },
  170: { key: 'withings_visceral_fat', decimals: 1 },
  226: { key: 'withings_bmr_kcal', decimals: 0 },
  227: { key: 'withings_metabolic_age_yr', decimals: 0 },
};

/**
 * Combines Withings body measures, daily activity, and nightly sleep summaries into per-day SourceDay rows.
 * Only days with at least one mapped metric are emitted.
 */
export function buildWithingsDays(input: {
  measures: WithingsMeasureGroup[];
  activities: WithingsActivity[];
  sleeps: WithingsSleepSummary[];
}): SourceDay[] {
  const days = new Map<string, Record<string, number | string | boolean | null>>();
  const dayOf = (date: string) => {
    let m = days.get(date);
    if (!m) { m = {}; days.set(date, m); }
    return m;
  };

  // 1. Body composition / temperature / SpO2 / VO2max (latest real measurement of the day wins per metric).
  const sortedGroups = [...input.measures]
    .filter((g) => g.category === 1)
    .sort((a, b) => a.date - b.date);
  for (const grp of sortedGroups) {
    const day = localDayFromEpochSec(grp.date, grp.timezone);
    for (const item of grp.measures) {
      if (typeof item?.type !== 'number' || typeof item.value !== 'number' || typeof item.unit !== 'number') continue;
      if (!Number.isFinite(item.value) || !Number.isFinite(item.unit)) continue;
      const spec = MEASTYPE_MAP[item.type];
      if (!spec) continue; // Strictly drops BP (9, 10), ECG (135-139), glucose (182), and unknown types.
      const scaled = round(item.value * 10 ** item.unit, spec.decimals);
      if (!Number.isFinite(scaled) || scaled <= 0) continue;
      if (spec.key === 'spo2Avg' && scaled > 100) continue;
      dayOf(day)[spec.key] = scaled;
    }
  }

  // 2. Daily activity summaries (zero is a valid counter/duration; physiological HR stays positive-only).
  for (const a of input.activities) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date)) continue;
    const m: Record<string, number> = {};
    if (nonNeg(a.steps) !== null) m.steps = Math.round(a.steps!);
    if (nonNeg(a.distance) !== null) m.walkRunDistanceM = round(a.distance!, 1);
    if (nonNeg(a.calories) !== null) m.activeKcal = round(a.calories!, 1);
    if (nonNeg(a.totalcalories) !== null) m.withings_total_kcal = round(a.totalcalories!, 1);
    if (nonNeg(a.elevation) !== null) m.flightsClimbed = round(a.elevation!, 1);
    if (nonNeg(a.active) !== null) m.exerciseMin = round(a.active! / 60, 1);
    if (pos(a.hr_average) !== null) m.hrAvg = round(a.hr_average!, 1);
    if (pos(a.hr_min) !== null) m.hrMin = round(a.hr_min!, 1);
    if (pos(a.hr_max) !== null) m.hrMax = round(a.hr_max!, 1);
    if (Object.keys(m).length) Object.assign(dayOf(a.date), m);
  }

  // 3. Nightly sleep summaries (morning it ends; if multiple exist for a morning, keep the longest sleep session).
  const bestSleepByDay = new Map<string, { scoreDur: number; s: WithingsSleepSummary }>();
  for (const s of input.sleeps) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date) || !s.data) continue;
    const d = s.data;
    const asleep = pos(d.total_sleep_time) ?? pos(d.asleepduration) ?? (s.enddate - s.startdate);
    const prev = bestSleepByDay.get(s.date);
    if (!prev || asleep > prev.scoreDur) bestSleepByDay.set(s.date, { scoreDur: asleep, s });
  }
  for (const [date, { s }] of bestSleepByDay) {
    const d = s.data!;
    const m: Record<string, number> = {};
    const asleepSec = pos(d.total_sleep_time) ?? pos(d.asleepduration);
    if (asleepSec !== null) m.sleepAsleepMin = round(asleepSec / 60, 1);
    if (pos(d.total_timeinbed) !== null) m.sleepInBedMin = round(d.total_timeinbed! / 60, 1);
    if (nonNeg(d.lightsleepduration) !== null && asleepSec !== null) m.sleepCoreMin = round(d.lightsleepduration! / 60, 1);
    if (nonNeg(d.deepsleepduration) !== null && asleepSec !== null) m.sleepDeepMin = round(d.deepsleepduration! / 60, 1);
    if (nonNeg(d.remsleepduration) !== null && asleepSec !== null) m.sleepRemMin = round(d.remsleepduration! / 60, 1);
    if (nonNeg(d.wakeupduration) !== null && asleepSec !== null) m.sleepAwakeMin = round(d.wakeupduration! / 60, 1);
    if (pos(d.rr_average) !== null) m.respiratoryRate = round(d.rr_average!, 1);
    if (pos(d.rr_min) !== null) m.respiratoryMin = round(d.rr_min!, 1);
    if (pos(d.rr_max) !== null) m.respiratoryMax = round(d.rr_max!, 1);
    if (pos(d.sleep_score) !== null) m.withings_sleep_score = round(d.sleep_score!, 0);
    if (pos(d.sleep_efficiency) !== null) {
      const eff = d.sleep_efficiency! <= 1 ? d.sleep_efficiency! * 100 : d.sleep_efficiency!;
      if (eff <= 100) m.withings_sleep_efficiency_pct = round(eff, 1);
    }
    if (pos(d.snoring) !== null) m.withings_snoring_min = round(d.snoring! / 60, 1);
    if (nonNeg(d.breathing_disturbances_intensity) !== null) {
      m.withings_breathing_disturbances = round(d.breathing_disturbances_intensity!, 1);
    }
    if (pos(d.hr_average) !== null) m.withings_sleep_hr_avg_bpm = round(d.hr_average!, 1);
    if (pos(d.hr_min) !== null) m.withings_sleep_hr_min_bpm = round(d.hr_min!, 1);
    if (pos(d.hr_max) !== null) m.withings_sleep_hr_max_bpm = round(d.hr_max!, 1);
    const latency = pos(d.sleep_latency) ?? pos(d.durationtosleep);
    if (latency !== null) m.withings_sleep_latency_min = round(latency / 60, 1);
    if (Object.keys(m).length) Object.assign(dayOf(date), m);
  }

  return [...days.entries()]
    .filter(([, m]) => Object.keys(m).length > 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, m]) => ({ day, m }));
}

/** Official Withings Measure v2 - Getworkouts category IDs mapped to closest Apple Health activity name + Withings sport. */
const WORKOUT_CATEGORIES: Record<number, { actName: string; sport: string }> = {
  1:   { actName: 'Walking', sport: 'walking' },
  2:   { actName: 'Running', sport: 'running' },
  3:   { actName: 'Hiking', sport: 'hiking' },
  4:   { actName: 'Skating Sports', sport: 'skating' },
  5:   { actName: 'Cycling', sport: 'bmx' },
  6:   { actName: 'Cycling', sport: 'bicycling' },
  7:   { actName: 'Swimming', sport: 'swimming' },
  8:   { actName: 'Surfing Sports', sport: 'surfing' },
  9:   { actName: 'Water Sports', sport: 'kitesurfing' },
  10:  { actName: 'Water Sports', sport: 'windsurfing' },
  11:  { actName: 'Surfing Sports', sport: 'bodyboard' },
  12:  { actName: 'Tennis', sport: 'tennis' },
  13:  { actName: 'Table Tennis', sport: 'table_tennis' },
  14:  { actName: 'Squash', sport: 'squash' },
  15:  { actName: 'Badminton', sport: 'badminton' },
  16:  { actName: 'Traditional Strength Training', sport: 'lift_weights' },
  17:  { actName: 'Functional Strength Training', sport: 'calisthenics' },
  18:  { actName: 'Elliptical', sport: 'elliptical' },
  19:  { actName: 'Pilates', sport: 'pilates' },
  20:  { actName: 'Basketball', sport: 'basketball' },
  21:  { actName: 'Soccer', sport: 'soccer' },
  22:  { actName: 'American Football', sport: 'football' },
  23:  { actName: 'Rugby', sport: 'rugby' },
  24:  { actName: 'Volleyball', sport: 'volleyball' },
  25:  { actName: 'Water Polo', sport: 'waterpolo' },
  26:  { actName: 'Equestrian Sports', sport: 'horse_riding' },
  27:  { actName: 'Golf', sport: 'golf' },
  28:  { actName: 'Yoga', sport: 'yoga' },
  29:  { actName: 'Dance', sport: 'dancing' },
  30:  { actName: 'Boxing', sport: 'boxing' },
  31:  { actName: 'Fencing', sport: 'fencing' },
  32:  { actName: 'Wrestling', sport: 'wrestling' },
  33:  { actName: 'Martial Arts', sport: 'martial_arts' },
  34:  { actName: 'Downhill Skiing', sport: 'skiing' },
  35:  { actName: 'Snowboarding', sport: 'snowboarding' },
  36:  { actName: 'Other', sport: 'other' },
  128: { actName: 'Other', sport: 'no_activity' },
  187: { actName: 'Rowing', sport: 'rowing' },
  188: { actName: 'Dance', sport: 'zumba' },
  191: { actName: 'Baseball', sport: 'baseball' },
  192: { actName: 'Handball', sport: 'handball' },
  193: { actName: 'Hockey', sport: 'hockey' },
  194: { actName: 'Hockey', sport: 'ice_hockey' },
  195: { actName: 'Climbing', sport: 'climbing' },
  196: { actName: 'Skating Sports', sport: 'ice_skating' },
  272: { actName: 'Mixed Cardio', sport: 'multi_sport' },
  306: { actName: 'Walking', sport: 'indoor_walking' },
  307: { actName: 'Running', sport: 'indoor_running' },
  308: { actName: 'Cycling', sport: 'indoor_cycling' },
};

export function mapWithingsCategory(category: number): { actName: string; sport: string } {
  return WORKOUT_CATEGORIES[category] ?? { actName: 'Other', sport: `category_${category}` };
}

/** Maps a single Withings workout into KROK's SourceWorkout shape. Returns null if invalid. */
export function mapWithingsWorkout(w: WithingsWorkout): SourceWorkout | null {
  const providerId = String(w.id).trim();
  if (!/^[0-9A-Za-z._-]{1,64}$/.test(providerId)) return null;
  const s = Math.round(w.startdate * 1000);
  const e = Math.round(w.enddate * 1000);
  if (!(Number.isFinite(s) && Number.isFinite(e) && e >= s)) return null;

  const { actName, sport } = mapWithingsCategory(w.category);
  const d = w.data ?? {};
  const elapsedSec = Math.max(0, w.enddate - w.startdate);
  const pauseSec = (nonNeg(d.pause_duration) ?? 0) + (nonNeg(d.algo_pause_duration) ?? 0);
  const dur = pos(d.effduration) ?? Math.max(0, elapsedSec - pauseSec);
  const dist = pos(d.distance) ?? pos(d.manual_distance);
  const en = pos(d.calories) ?? pos(d.manual_calories);
  const hrAvg = pos(d.hr_average);
  const hrMax = pos(d.hr_max);

  const metrics: Record<string, number | string | boolean | null> = {};
  if (pos(d.steps) !== null) metrics.steps = Math.round(d.steps!);
  if (pos(d.elevation) !== null) metrics.floors_climbed = round(d.elevation!, 1);
  if (pos(d.hr_min) !== null) metrics.hr_min_bpm = round(d.hr_min!, 1);
  if (pos(d.hr_zone_0) !== null) metrics.hr_zone_0_s = Math.round(d.hr_zone_0!);
  if (pos(d.hr_zone_1) !== null) metrics.hr_zone_1_s = Math.round(d.hr_zone_1!);
  if (pos(d.hr_zone_2) !== null) metrics.hr_zone_2_s = Math.round(d.hr_zone_2!);
  if (pos(d.hr_zone_3) !== null) metrics.hr_zone_3_s = Math.round(d.hr_zone_3!);
  if (pos(d.spo2_average) !== null && d.spo2_average! <= 100) metrics.spo2_avg_pct = round(d.spo2_average!, 1);
  if (pos(d.pool_laps) !== null) metrics.pool_laps = Math.round(d.pool_laps!);
  if (pos(d.strokes) !== null) metrics.strokes = Math.round(d.strokes!);
  if (pos(d.pool_length) !== null) metrics.pool_length_m = round(d.pool_length!, 1);
  if (pos(d.intensity) !== null) metrics.intensity = round(d.intensity!, 1);

  return {
    providerId,
    s,
    e,
    actName,
    sport,
    dur: round(dur, 1),
    ...(dist !== null ? { dist: round(dist, 1) } : {}),
    ...(en !== null ? { en: round(en, 1) } : {}),
    ...(hrAvg !== null ? { hrAvg: round(hrAvg, 1) } : {}),
    ...(hrMax !== null ? { hrMax: round(hrMax, 1) } : {}),
    tz: validTz(w.timezone),
    ...(Object.keys(metrics).length ? { metrics } : {}),
  };
}
