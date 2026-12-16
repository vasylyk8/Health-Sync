import { AccountError } from '../account.js';
import { EXT_ID_RE, extWorkoutId, type SourceDay, type SourceWorkout } from '../sources/store.js';

export const MAX_BATCH_WORKOUTS = 500;
export const MAX_BATCH_DAYS = 1000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_EPOCH_MS = Date.UTC(2000, 0, 1);

/** Canonical daily keys from docs/DATA_CONTRACT.md + documented garmin_* daily metrics. */
export const ALLOWED_GARMIN_DAILY_KEYS = new Set<string>([
  'steps',
  'restingHr',
  'activeKcal',
  'basalKcal',
  'hrMin',
  'hrMax',
  'hrAvg',
  'spo2Avg',
  'spo2Min',
  'spo2Max',
  'respiratoryRate',
  'sleepAsleepMin',
  'sleepInBedMin',
  'sleepCoreMin',
  'sleepDeepMin',
  'sleepRemMin',
  'sleepAwakeMin',
  'hrvRmssd',
  'bodyMassKg',
  'bodyFatPct',
  'leanMassKg',
  'bmi',
  'vo2max',
  'garmin_rhr_7d_avg_bpm',
  'garmin_total_kcal',
  'garmin_distance_m',
  'garmin_moderate_min',
  'garmin_vigorous_min',
  'garmin_stress_avg',
  'garmin_stress_max',
  'garmin_body_battery_high',
  'garmin_body_battery_low',
  'garmin_body_battery_charged',
  'garmin_body_battery_drained',
  'garmin_sleep_score',
  'garmin_sleep_stress_avg',
  'garmin_skin_temp_c',
  'garmin_muscle_mass_kg',
  'garmin_bone_mass_kg',
  'garmin_body_water_pct',
  'garmin_lthr_bpm',
  'garmin_fitness_age',
  'garmin_load_acute',
  'garmin_load_chronic',
  'garmin_acwr',
  'garmin_acwr_status',
]);

/** Prohibited health categories (privacy policy) + PII + GPS/location keys. */
const PROHIBITED_GARMIN_CI_RE =
  /ecg|electrocardiogram|blood.?pressure|systolic|diastolic|glucose|insulin|diabet|menstrua|pregnan|ovulat|fertile|reproduct|medicat|drug|email|phone|address|birth|first.?name|last.?name|full.?name|latitude|longitude|location.?name|nec_|swc_|start_position|end_position|gps|coords?|coordinates|(?:^|[._-])(lat|lon|lng)(?:$|[._-])/i;
const PROHIBITED_GARMIN_CAMEL_RE = /[a-z](?:Lat|Lon|Lng)(?:$|[A-Z0-9._-])/;

export const isProhibitedGarminKey = (value: string): boolean =>
  PROHIBITED_GARMIN_CI_RE.test(value) || PROHIBITED_GARMIN_CAMEL_RE.test(value);

const GARMIN_WORKOUT_METRIC_KEY_RE = /^garmin_[a-z0-9_]{1,48}$/;

const DAILY_BOUNDS: Record<string, [number, number]> = {
  steps: [0, 250_000],
  restingHr: [20, 220],
  garmin_rhr_7d_avg_bpm: [20, 220],
  activeKcal: [0, 25_000],
  basalKcal: [0, 15_000],
  garmin_total_kcal: [0, 35_000],
  garmin_distance_m: [0, 1_000_000],
  hrMin: [20, 260],
  hrMax: [20, 260],
  hrAvg: [20, 260],
  spo2Avg: [50, 100],
  spo2Min: [50, 100],
  spo2Max: [50, 100],
  respiratoryRate: [4, 80],
  sleepAsleepMin: [0, 1440],
  sleepInBedMin: [0, 1440],
  sleepCoreMin: [0, 1440],
  sleepDeepMin: [0, 1440],
  sleepRemMin: [0, 1440],
  sleepAwakeMin: [0, 1440],
  hrvRmssd: [1, 400],
  bodyMassKg: [15, 500],
  garmin_muscle_mass_kg: [5, 300],
  garmin_bone_mass_kg: [0.5, 50],
  bodyFatPct: [1, 80],
  garmin_body_water_pct: [10, 90],
  bmi: [5, 100],
  vo2max: [10, 105],
  garmin_fitness_age: [10, 120],
  garmin_moderate_min: [0, 1440],
  garmin_vigorous_min: [0, 1440],
  garmin_stress_avg: [0, 100],
  garmin_stress_max: [0, 100],
  garmin_body_battery_high: [0, 100],
  garmin_body_battery_low: [0, 100],
  garmin_body_battery_charged: [0, 100],
  garmin_body_battery_drained: [0, 100],
  garmin_sleep_score: [0, 100],
  garmin_sleep_stress_avg: [0, 100],
  garmin_skin_temp_c: [-15, 45],
  garmin_lthr_bpm: [60, 230],
  garmin_load_acute: [0, 50_000],
  garmin_load_chronic: [0, 50_000],
  garmin_acwr: [0, 10],
};

function bad(msg: string): never {
  throw new AccountError('invalid-argument', msg);
}

function assertCleanText(value: unknown, label: string, maxLen: number): string {
  if (typeof value !== 'string') bad(`${label} must be a string.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) bad(`${label} is invalid.`);
  if (isProhibitedGarminKey(trimmed)) bad(`Excluded or prohibited category in ${label}.`);
  return trimmed;
}

function optionalFinite(value: unknown, label: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    bad(`${label} out of range.`);
  }
  return value;
}

function sanitizeLap(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('Workout lap must be an object.');
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isProhibitedGarminKey(k)) bad(`Excluded category in lap key "${k}".`);
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) bad(`Non-finite lap metric "${k}".`);
      out[k] = v;
    } else if (typeof v === 'boolean') {
      out[k] = v;
    } else if (typeof v === 'string') {
      if (v.length > 64 || isProhibitedGarminKey(v)) bad(`Invalid lap value for "${k}".`);
      out[k] = v;
    } else {
      bad(`Unsupported lap value type for "${k}".`);
    }
  }
  return out;
}

export function validateGarminWorkout(raw: unknown, nowMs: number): SourceWorkout {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('Workout must be an object.');
  const r = raw as Record<string, unknown>;
  const providerId = assertCleanText(r.providerId, 'providerId', 64);
  if (!EXT_ID_RE.test(extWorkoutId('garmin', providerId))) bad('Invalid workout providerId.');

  const s = r.s;
  const e = r.e;
  const maxAllowed = nowMs + 7 * 86_400_000;
  if (typeof s !== 'number' || !Number.isFinite(s) || s < MIN_EPOCH_MS || s > maxAllowed) {
    bad('Workout start time out of bounds.');
  }
  if (typeof e !== 'number' || !Number.isFinite(e) || e < s || e > maxAllowed) {
    bad('Workout end time out of bounds.');
  }

  const actName = assertCleanText(r.actName, 'actName', 64);
  const sport = assertCleanText(r.sport, 'sport', 64);
  const dur = optionalFinite(r.dur, 'dur', 0, 14 * 86_400);
  const dist = optionalFinite(r.dist, 'dist', 0, 5_000_000);
  const en = optionalFinite(r.en, 'en', 0, 100_000);
  const hrAvg = optionalFinite(r.hrAvg, 'hrAvg', 20, 260);
  const hrMax = optionalFinite(r.hrMax, 'hrMax', 20, 260);

  let device: string | undefined;
  if (r.device !== undefined && r.device !== null) {
    device = assertCleanText(r.device, 'device', 80);
  }

  let tz: string | undefined;
  if (r.tz !== undefined && r.tz !== null) {
    tz = assertCleanText(r.tz, 'tz', 64);
  }

  let metrics: Record<string, number | string | boolean | null> | undefined;
  if (r.metrics !== undefined && r.metrics !== null) {
    if (typeof r.metrics !== 'object' || Array.isArray(r.metrics)) bad('Workout metrics must be an object.');
    metrics = {};
    for (const [k, v] of Object.entries(r.metrics)) {
      if (isProhibitedGarminKey(k) || !GARMIN_WORKOUT_METRIC_KEY_RE.test(k)) {
        bad(`Disallowed workout metric "${k}".`);
      }
      if (v === null || v === undefined) continue;
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) bad(`Non-finite workout metric "${k}".`);
        metrics[k] = v;
      } else if (typeof v === 'boolean') {
        metrics[k] = v;
      } else if (typeof v === 'string') {
        if (v.length > 64 || isProhibitedGarminKey(v)) bad(`Disallowed string in metric "${k}".`);
        metrics[k] = v;
      } else {
        bad(`Unsupported metric type for "${k}".`);
      }
    }
  }

  let laps: Record<string, unknown>[] | undefined;
  if (r.laps !== undefined && r.laps !== null) {
    if (!Array.isArray(r.laps) || r.laps.length > 500) bad('Workout laps invalid.');
    laps = r.laps.map(sanitizeLap);
  }

  return {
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
    ...(device !== undefined ? { device } : {}),
    ...(tz !== undefined ? { tz } : {}),
    ...(laps?.length ? { laps } : {}),
    ...(metrics && Object.keys(metrics).length ? { metrics } : {}),
  };
}

export function validateGarminDay(raw: unknown): SourceDay {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('Day must be an object.');
  const r = raw as Record<string, unknown>;
  if (typeof r.day !== 'string' || !DATE_RE.test(r.day)) bad('Day must be YYYY-MM-DD.');
  const parsed = Date.parse(r.day + 'T00:00:00Z');
  if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== r.day) {
    bad('Invalid calendar date.');
  }
  if (!r.m || typeof r.m !== 'object' || Array.isArray(r.m)) bad('Day metrics missing.');

  const m: Record<string, number | string | boolean | null> = {};
  for (const [k, v] of Object.entries(r.m)) {
    if (isProhibitedGarminKey(k) || !ALLOWED_GARMIN_DAILY_KEYS.has(k)) {
      bad(`Disallowed Garmin daily metric "${k}".`);
    }
    if (v === null || v === undefined) continue;
    if (k === 'garmin_acwr_status') {
      if (typeof v !== 'string' || v.length > 32 || isProhibitedGarminKey(v)) {
        bad('Invalid garmin_acwr_status.');
      }
      m[k] = v;
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      bad(`Daily metric "${k}" must be a finite number.`);
    }
    const bounds = DAILY_BOUNDS[k];
    if (bounds && (v < bounds[0] || v > bounds[1])) {
      bad(`Daily metric "${k}" out of bounds.`);
    }
    m[k] = v;
  }

  if (Object.keys(m).length === 0) bad('Day has no valid metrics.');
  return { day: r.day, m };
}

export function validateGarminBatch(
  workoutsRaw: unknown,
  daysRaw: unknown,
  windowRaw: unknown,
  nowMs: number,
): { workouts?: SourceWorkout[]; days?: SourceDay[]; window?: { start: number; end: number } } {
  let workouts: SourceWorkout[] | undefined;
  if (workoutsRaw !== undefined && workoutsRaw !== null) {
    if (!Array.isArray(workoutsRaw)) bad('workouts must be an array.');
    if (workoutsRaw.length > MAX_BATCH_WORKOUTS) bad(`Too many workouts in batch (max ${MAX_BATCH_WORKOUTS}).`);
    workouts = workoutsRaw.map((w) => validateGarminWorkout(w, nowMs));
  }

  let days: SourceDay[] | undefined;
  if (daysRaw !== undefined && daysRaw !== null) {
    if (!Array.isArray(daysRaw)) bad('days must be an array.');
    if (daysRaw.length > MAX_BATCH_DAYS) bad(`Too many days in batch (max ${MAX_BATCH_DAYS}).`);
    days = daysRaw.map((d) => validateGarminDay(d));
  }

  if ((!workouts || workouts.length === 0) && (!days || days.length === 0)) {
    bad('Batch must include at least one workout or daily record.');
  }

  let window: { start: number; end: number } | undefined;
  if (windowRaw !== undefined && windowRaw !== null) {
    if (typeof windowRaw !== 'object' || Array.isArray(windowRaw)) bad('window must be an object.');
    const w = windowRaw as Record<string, unknown>;
    if (
      typeof w.start !== 'number' ||
      typeof w.end !== 'number' ||
      !Number.isFinite(w.start) ||
      !Number.isFinite(w.end) ||
      w.start < MIN_EPOCH_MS ||
      w.end < w.start ||
      w.end > nowMs + 7 * 86_400_000
    ) {
      bad('window bounds invalid.');
    }
    window = { start: w.start, end: w.end };
  }

  return { workouts, days, window };
}
