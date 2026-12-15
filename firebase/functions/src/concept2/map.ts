/**
 * Maps Concept2 Logbook result payloads into KROK's §2a SourceWorkout shape (docs/DATA_CONTRACT.md, "Concept2 Logbook").
 *
 * Key Concept2 API semantics (https://log.concept2.com/developers/documentation/):
 * - `date` / `date_utc` is the END of the workout, NOT the start.
 * - `time` and `rest_time` are in tenths of a second (`1200` = 120.0 s). For interval workouts `time` is work time only.
 * - `distance` and `rest_distance` are in metres; for interval workouts `distance` is work distance only.
 * - Pace is per 500 m for RowErg/SkiErg/etc., and per 1,000 m for BikeErg (`type === 'bike'`).
 */
import type { SourceWorkout } from '../sources/store.js';
import type { Concept2Result, Concept2SplitOrInterval } from './client.js';

const TYPE_TO_APPLE: Record<string, string> = {
  rower: 'Rowing',
  dynamic: 'Rowing',
  slides: 'Rowing',
  water: 'Rowing',
  skierg: 'Cross Country Skiing',
  snow: 'Cross Country Skiing',
  rollerski: 'Cross Country Skiing',
  bike: 'Cycling',
  paddle: 'Paddle Sports',
  multierg: 'Mixed Cardio',
};

const pos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const nonNeg = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const round1 = (v: number): number => Math.round(v * 10) / 10;

/** Parses Concept2 `"YYYY-MM-DD HH:MM:SS"` (or `"YYYY-MM-DD"`) as UTC epoch ms. */
export function parseConcept2UtcMs(s: string | null | undefined): number | null {
  if (typeof s !== 'string') return null;
  const trimmed = s.trim();
  if (!trimmed) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T00:00:00Z`
    : /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(trimmed)
      ? `${trimmed.slice(0, 10)}T${trimmed.slice(11, 19)}Z`
      : null;
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function validIana(tz: string | null | undefined): string | null {
  if (typeof tz !== 'string' || !tz.trim()) return null;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz.trim() });
    return tz.trim();
  } catch {
    return null;
  }
}

function paceKey(type: string): 'pace_s_per_1000m' | 'pace_s_per_500m' {
  return type === 'bike' ? 'pace_s_per_1000m' : 'pace_s_per_500m';
}

function computePaceSec(durationSec: number, distanceM: number, type: string): number | null {
  if (!(durationSec > 0 && distanceM > 0)) return null;
  const unitM = type === 'bike' ? 1000 : 500;
  return round1((durationSec * unitM) / distanceM);
}

function mapSplitOrInterval(item: Concept2SplitOrInterval, kind: 'split' | 'interval', type: string): Record<string, unknown> | null {
  const timeTenths = nonNeg(item.time);
  const distM = nonNeg(item.distance);
  if (timeTenths === null && distM === null) return null;
  const out: Record<string, unknown> = { kind };
  const durSec = timeTenths !== null ? round1(timeTenths / 10) : null;
  if (distM !== null) out.distance_m = distM;
  if (durSec !== null) out.duration_s = durSec;
  if (durSec !== null && distM !== null) {
    const pace = computePaceSec(durSec, distM, type);
    if (pace !== null) out[paceKey(type)] = pace;
  }
  const spm = pos(item.stroke_rate);
  if (spm !== null) out.stroke_rate_spm = spm;
  const cal = pos(item.calories_total);
  if (cal !== null) out.calories_kcal = cal;
  const wm = pos(item.wattminutes_total);
  if (wm !== null) out.watt_minutes = wm;
  const hr = item.heart_rate;
  if (hr && typeof hr === 'object') {
    if (pos(hr.average) !== null) out.hr_avg_bpm = pos(hr.average);
    if (pos(hr.min) !== null) out.hr_min_bpm = pos(hr.min);
    if (pos(hr.max) !== null) out.hr_max_bpm = pos(hr.max);
    if (pos(hr.ending) !== null) out.hr_ending_bpm = pos(hr.ending);
    if (pos(hr.rest) !== null) out.hr_rest_bpm = pos(hr.rest);
    if (pos(hr.recovery) !== null) out.hr_recovery_bpm = pos(hr.recovery);
  }
  if (kind === 'interval') {
    if (typeof item.type === 'string' && item.type.trim()) out.interval_type = item.type.trim();
    const rt = pos(item.rest_time);
    if (rt !== null) out.rest_duration_s = round1(rt / 10);
    const rd = pos(item.rest_distance);
    if (rd !== null) out.rest_distance_m = rd;
    if (typeof item.machine === 'string' && item.machine.trim()) out.machine = item.machine.trim();
  }
  return out;
}

export function mapConcept2Result(raw: Concept2Result): SourceWorkout | null {
  const endMs = parseConcept2UtcMs(raw.date_utc) ?? parseConcept2UtcMs(raw.date);
  if (endMs === null) return null;

  const workTenths = nonNeg(raw.time);
  if (workTenths === null) return null;
  const restTenths = nonNeg(raw.rest_time) ?? 0;
  const workSec = round1(workTenths / 10);
  const elapsedMs = Math.round(((workTenths + restTenths) / 10) * 1000);
  const startMs = endMs - Math.max(0, elapsedMs);

  const type = raw.type.trim().toLowerCase();
  const actName = TYPE_TO_APPLE[type] ?? 'Other';
  const dist = pos(raw.distance);
  const en = pos(raw.calories_total);
  const hrAvg = pos(raw.heart_rate?.average);
  const hrMax = pos(raw.heart_rate?.max);
  const tz = validIana(raw.timezone);
  const device = typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : null;

  const laps: Record<string, unknown>[] = [];
  if (Array.isArray(raw.workout?.splits)) {
    for (const s of raw.workout.splits) {
      if (s && typeof s === 'object') {
        const mapped = mapSplitOrInterval(s, 'split', type);
        if (mapped) laps.push(mapped);
      }
    }
  }
  if (Array.isArray(raw.workout?.intervals)) {
    for (const iv of raw.workout.intervals) {
      if (iv && typeof iv === 'object') {
        const mapped = mapSplitOrInterval(iv, 'interval', type);
        if (mapped) laps.push(mapped);
      }
    }
  }

  const metrics: Record<string, number | string | boolean | null> = {};
  if (typeof raw.workout_type === 'string' && raw.workout_type.trim() && raw.workout_type !== 'unknown') {
    metrics.workout_type = raw.workout_type.trim();
  }
  if (pos(raw.stroke_rate) !== null) metrics.stroke_rate_spm = pos(raw.stroke_rate);
  if (pos(raw.stroke_count) !== null) metrics.stroke_count = pos(raw.stroke_count);
  if (pos(raw.drag_factor) !== null) metrics.drag_factor = pos(raw.drag_factor);
  if (pos(raw.wattminutes_total) !== null) metrics.watt_minutes = pos(raw.wattminutes_total);
  if (workSec > 0 && dist !== null) {
    const pace = computePaceSec(workSec, dist, type);
    if (pace !== null) metrics[paceKey(type)] = pace;
  }
  if (restTenths > 0) metrics.rest_duration_s = round1(restTenths / 10);
  if (pos(raw.rest_distance) !== null) metrics.rest_distance_m = pos(raw.rest_distance);
  const hr = raw.heart_rate;
  if (hr && typeof hr === 'object') {
    if (pos(hr.min) !== null) metrics.hr_min_bpm = pos(hr.min);
    if (pos(hr.ending) !== null) metrics.hr_ending_bpm = pos(hr.ending);
    if (pos(hr.recovery) !== null) metrics.hr_recovery_bpm = pos(hr.recovery);
    const zt = hr.zones?.time;
    if (zt && typeof zt === 'object') {
      for (const z of ['1', '2', '3', '4', '5']) {
        const sec = nonNeg(zt[z]);
        if (sec !== null) metrics[`hr_zone_${z}_s`] = sec;
      }
    }
  }
  if (raw.weight_class === 'H' || raw.weight_class === 'L') metrics.weight_class = raw.weight_class;
  if (typeof raw.verified === 'boolean') metrics.verified = raw.verified;
  if (typeof raw.ranked === 'boolean') metrics.ranked = raw.ranked;

  return {
    providerId: String(raw.id),
    s: startMs,
    e: endMs,
    actName,
    sport: type,
    dur: workSec > 0 ? workSec : null,
    dist,
    en,
    hrAvg,
    hrMax,
    tz,
    device,
    ...(laps.length ? { laps } : {}),
    ...(Object.keys(metrics).length ? { metrics } : {}),
  };
}
