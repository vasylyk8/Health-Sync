/**
 * Pure field-by-field mapping from Wahoo Cloud API responses into KROK's §2a provider store
 * (ext.wahoo.workout and ext.wahoo.daily). See docs/DATA_CONTRACT.md ("Wahoo").
 *
 * - Never downloads or stores FIT files or GPS coordinates (Wahoo API Agreement).
 * - Skips third-party workouts (fitness_app_id >= 1000) to respect upstream rules.
 * - Parses Wahoo's decimal string fields safely without inventing values.
 */
import type { SourceDay, SourceWorkout } from '../sources/store.js';
import type { WahooPowerZone, WahooWorkout } from './client.js';

interface ActivityMap {
  actName: string;
  sport: string;
}

/** Official Wahoo workout_type_id mapping (https://cloud-api.wahooligan.com/#workout-types). */
const WORKOUT_TYPES: Record<number, ActivityMap> = {
  0: { actName: 'Cycling', sport: 'biking' },
  1: { actName: 'Running', sport: 'running' },
  2: { actName: 'Other', sport: 'fitness_equipment' },
  3: { actName: 'Running', sport: 'running_track' },
  4: { actName: 'Running', sport: 'running_trail' },
  5: { actName: 'Running', sport: 'running_treadmill' },
  6: { actName: 'Walking', sport: 'walking' },
  7: { actName: 'Walking', sport: 'walking_speed' },
  8: { actName: 'Walking', sport: 'walking_nordic' },
  9: { actName: 'Hiking', sport: 'hiking' },
  10: { actName: 'Hiking', sport: 'mountaineering' },
  11: { actName: 'Cycling', sport: 'biking_cyclocross' },
  12: { actName: 'Cycling', sport: 'biking_indoor' },
  13: { actName: 'Cycling', sport: 'biking_mountain' },
  14: { actName: 'Cycling', sport: 'biking_recumbent' },
  15: { actName: 'Cycling', sport: 'biking_road' },
  16: { actName: 'Cycling', sport: 'biking_track' },
  18: { actName: 'Other', sport: 'fitness_equipment' },
  19: { actName: 'Running', sport: 'treadmill' },
  20: { actName: 'Elliptical', sport: 'elliptical' },
  21: { actName: 'Cycling', sport: 'indoor_bike' },
  22: { actName: 'Rowing', sport: 'indoor_rower' },
  23: { actName: 'Stair Climbing', sport: 'climber' },
  25: { actName: 'Swimming', sport: 'swimming_lap' },
  26: { actName: 'Swimming', sport: 'swimming_open_water' },
  27: { actName: 'Snowboarding', sport: 'snowboarding' },
  28: { actName: 'Downhill Skiing', sport: 'skiing' },
  29: { actName: 'Downhill Skiing', sport: 'skiing_downhill' },
  30: { actName: 'Cross Country Skiing', sport: 'skiing_cross_country' },
  31: { actName: 'Skating Sports', sport: 'skating' },
  32: { actName: 'Skating Sports', sport: 'skating_ice' },
  33: { actName: 'Skating Sports', sport: 'skating_inline' },
  34: { actName: 'Skating Sports', sport: 'longboarding' },
  35: { actName: 'Sailing', sport: 'sailing' },
  36: { actName: 'Water Sports', sport: 'windsurfing' },
  37: { actName: 'Paddle Sports', sport: 'canoeing' },
  38: { actName: 'Paddle Sports', sport: 'kayaking' },
  39: { actName: 'Rowing', sport: 'rowing' },
  40: { actName: 'Water Sports', sport: 'kiteboarding' },
  41: { actName: 'Paddle Sports', sport: 'stand_up_paddle' },
  42: { actName: 'Functional Strength Training', sport: 'workout' },
  43: { actName: 'Mixed Cardio', sport: 'cardio_class' },
  44: { actName: 'Stair Climbing', sport: 'stair_climber' },
  45: { actName: 'Wheelchair Walk Pace', sport: 'wheelchair' },
  46: { actName: 'Golf', sport: 'golfing' },
  47: { actName: 'Other', sport: 'other' },
  49: { actName: 'Cycling', sport: 'indoor_cycling_class' },
  56: { actName: 'Walking', sport: 'walking_treadmill' },
  61: { actName: 'Cycling', sport: 'indoor_trainer' },
  62: { actName: 'Multisport', sport: 'multisport' },
  63: { actName: 'Transition', sport: 'transition' },
  64: { actName: 'Cycling', sport: 'ebiking' },
  66: { actName: 'Yoga', sport: 'yoga' },
  67: { actName: 'Running', sport: 'running_race' },
  68: { actName: 'Cycling', sport: 'virtual_ride' },
  70: { actName: 'Hand Cycling', sport: 'handcycling' },
  71: { actName: 'Running', sport: 'virtual_run' },
};

export function parseWahooNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Maps one completed Wahoo workout into a SourceWorkout.
 * Returns null if the workout is incomplete (no workout_summary), third-party (fitness_app_id >= 1000),
 * or lacks a valid start timestamp.
 */
export function mapWahooWorkout(w: WahooWorkout): SourceWorkout | null {
  const summary = w.workout_summary;
  if (!summary) return null;
  if (typeof summary.fitness_app_id === 'number' && summary.fitness_app_id >= 1000) return null;
  if (typeof w.id !== 'number' || !Number.isInteger(w.id)) return null;

  const startMs = typeof w.starts === 'string' ? Date.parse(w.starts) : Number.NaN;
  if (!Number.isFinite(startMs)) return null;

  const activeDur = parseWahooNumber(summary.duration_active_accum);
  const totalDur = parseWahooNumber(summary.duration_total_accum);
  const pausedDur = parseWahooNumber(summary.duration_paused_accum);
  const fallbackDur = typeof w.minutes === 'number' && Number.isFinite(w.minutes) && w.minutes > 0 ? w.minutes * 60 : null;
  const dur = positiveOrNull(activeDur) ?? positiveOrNull(totalDur) ?? fallbackDur;
  const spanSec = positiveOrNull(totalDur) ?? dur ?? 0;
  const endMs = startMs + Math.round(spanSec * 1000);

  const mapped = (typeof w.workout_type_id === 'number' ? WORKOUT_TYPES[w.workout_type_id] : undefined) ?? { actName: 'Other', sport: 'wahoo_workout' };

  const metrics: Record<string, number | string | boolean | null> = {};
  const ascent = nonNegOrNull(parseWahooNumber(summary.ascent_accum));
  const cadence = positiveOrNull(parseWahooNumber(summary.cadence_avg));
  const powerAvg = positiveOrNull(parseWahooNumber(summary.power_avg));
  const powerNp = positiveOrNull(parseWahooNumber(summary.power_bike_np_last));
  const powerTss = positiveOrNull(parseWahooNumber(summary.power_bike_tss_last));
  const speedAvg = positiveOrNull(parseWahooNumber(summary.speed_avg));
  const workJ = positiveOrNull(parseWahooNumber(summary.work_accum));
  const paused = positiveOrNull(pausedDur);

  if (ascent !== null) metrics.wahoo_ascent_m = round2(ascent);
  if (cadence !== null) metrics.wahoo_cadence_avg_rpm = round2(cadence);
  if (powerAvg !== null) metrics.wahoo_power_avg_w = round2(powerAvg);
  if (powerNp !== null) metrics.wahoo_power_np_w = round2(powerNp);
  if (powerTss !== null) metrics.wahoo_power_tss = round2(powerTss);
  if (speedAvg !== null) metrics.wahoo_speed_avg_mps = round2(speedAvg);
  if (workJ !== null) metrics.wahoo_work_kj = round2(workJ / 1000);
  if (paused !== null) metrics.wahoo_duration_paused_s = round2(paused);
  if (summary.manual === true) metrics.wahoo_manual = true;
  if (summary.edited === true) metrics.wahoo_edited = true;

  const dist = nonNegOrNull(parseWahooNumber(summary.distance_accum));
  const en = positiveOrNull(parseWahooNumber(summary.calories_accum));
  const hrAvg = positiveOrNull(parseWahooNumber(summary.heart_rate_avg));
  const tz = typeof summary.time_zone === 'string' && summary.time_zone.trim() ? summary.time_zone.trim() : null;

  return {
    providerId: String(w.id),
    s: startMs,
    e: endMs,
    actName: mapped.actName,
    sport: mapped.sport,
    dur: dur !== null ? round2(dur) : null,
    dist: dist !== null ? round2(dist) : null,
    en: en !== null ? round2(en) : null,
    hrAvg: hrAvg !== null ? round2(hrAvg) : null,
    tz,
    metrics: Object.keys(metrics).length ? metrics : undefined,
  };
}

/**
 * Maps Wahoo power zones into a single SourceDay row dated by the zone's updated_at (YYYY-MM-DD),
 * preferring the cycling family (workout_type_family_id === 0) and most recently updated entry.
 */
export function mapWahooPowerZones(zones: WahooPowerZone[], fallbackDay: string): SourceDay[] {
  if (!zones.length) return [];
  const sorted = [...zones].sort((a, b) => {
    const aCycling = a.workout_type_family_id === 0 ? 1 : 0;
    const bCycling = b.workout_type_family_id === 0 ? 1 : 0;
    if (aCycling !== bCycling) return bCycling - aCycling;
    const aMs = a.updated_at ? Date.parse(a.updated_at) : 0;
    const bMs = b.updated_at ? Date.parse(b.updated_at) : 0;
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });
  const best = sorted[0]!;
  const m: Record<string, number | string | boolean | null> = {};
  const ftp = positiveOrNull(parseWahooNumber(best.ftp));
  const cp = positiveOrNull(parseWahooNumber(best.critical_power));
  const count = positiveOrNull(parseWahooNumber(best.zone_count));
  if (ftp !== null) m.wahoo_ftp_w = round2(ftp);
  if (cp !== null) m.wahoo_critical_power_w = round2(cp);
  if (count !== null) m.wahoo_power_zone_count = Math.round(count);
  const zVals = [best.zone_1, best.zone_2, best.zone_3, best.zone_4, best.zone_5, best.zone_6, best.zone_7];
  zVals.forEach((z, idx) => {
    const v = positiveOrNull(parseWahooNumber(z));
    if (v !== null) m[`wahoo_power_zone_${idx + 1}_w`] = round2(v);
  });
  if (!Object.keys(m).length) return [];
  const rawDay = typeof best.updated_at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(best.updated_at)
    ? best.updated_at.slice(0, 10)
    : fallbackDay;
  const day = !Number.isNaN(Date.parse(rawDay + 'T00:00:00Z')) ? rawDay : fallbackDay;
  return [{ day, m }];
}

function positiveOrNull(v: number | null): number | null {
  return v !== null && v > 0 ? v : null;
}

function nonNegOrNull(v: number | null): number | null {
  return v !== null && v >= 0 ? v : null;
}
