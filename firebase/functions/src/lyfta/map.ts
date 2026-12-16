/**
 * Maps Lyfta API v1 workouts into KROK's provider-neutral SourceWorkout (sources/store.ts).
 *
 * Rules (docs/DATA_CONTRACT.md, docs/integrations/plans/lyfta.md):
 * - Every weight and volume is normalized to kg (lb -> kg when weight_unit === 'lb').
 * - Known Lyfta quirks handled: `excercise_name` (double-c), numeric strings, `is_completed: false` on real sets.
 * - Never invents scores (e.g. estimated 1RM is only passed through if Lyfta provides it).
 * - Never stores free-text notes (`description`) or user identifiers (`user.username`).
 */
import type { SourceWorkout } from '../sources/store.js';
import type { LyftaExerciseRaw, LyftaSetRaw, LyftaWorkoutRaw } from './client.js';

const LB_TO_KG = 0.45359237;
const PROVIDER_ID_RE = /^[0-9A-Za-z._-]{1,64}$/;

const SET_TYPES: Record<string, string> = {
  '1': 'normal',
  '2': 'warmup',
  '3': 'dropset',
  '4': 'failure',
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function parseNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Parses ISO 8601 ("2026-08-20T17:05:00.000Z") or MySQL-style UTC ("2025-07-15 06:42:09") to epoch ms. */
export function parseLyftaDate(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  // Date-only: treat as UTC midnight.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const ms = Date.parse(`${s}T00:00:00Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  // Space-separated datetime without timezone offset: treat as UTC.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)
    ? `${s.replace(' ', 'T')}Z`
    : s;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/** Parses Lyfta workout_duration ("HH:MM:SS", "MM:SS", or numeric seconds) to positive seconds. */
export function parseLyftaDuration(raw: unknown): number | null {
  const direct = parseNum(raw);
  if (direct !== null) return direct > 0 ? Math.round(direct) : null;
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split(':').map((p) => Number(p));
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return null;
  if (parts.length === 3) {
    const secs = parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
    return secs > 0 ? Math.round(secs) : null;
  }
  if (parts.length === 2) {
    const secs = parts[0]! * 60 + parts[1]!;
    return secs > 0 ? Math.round(secs) : null;
  }
  return null;
}

function toKg(val: number | null, unit: 'kg' | 'lb'): number | null {
  if (val === null || val < 0) return null;
  return round2(unit === 'lb' ? val * LB_TO_KG : val);
}

function mapSet(exerciseName: string, exerciseType: string | null, raw: LyftaSetRaw, unit: 'kg' | 'lb'): Record<string, unknown> | null {
  const weightKg = toKg(parseNum(raw.weight), unit);
  const repsRaw = parseNum(raw.reps);
  const reps = repsRaw !== null && repsRaw > 0 ? Math.round(repsRaw) : null;
  const rir = parseNum(raw.rir);
  const rpe = parseNum(raw.rpe);
  const durationS = parseNum(raw.duration);
  const distanceM = parseNum(raw.distance);
  const prType = typeof raw.record_type === 'string' && raw.record_type.trim() ? raw.record_type.trim() : null;
  const prLevel = typeof raw.record_level === 'string' && raw.record_level.trim() ? raw.record_level.trim() : null;
  const prValue = parseNum(raw.record_value) ?? (typeof raw.record_value === 'string' && raw.record_value.trim() ? raw.record_value.trim() : null);
  const est1rm = toKg(parseNum(raw.estimated_rm ?? raw.estimated_1rm), unit);

  // Skip completely empty placeholder sets.
  if (
    (weightKg === null || weightKg === 0) &&
    reps === null &&
    (durationS === null || durationS <= 0) &&
    (distanceM === null || distanceM <= 0) &&
    prType === null
  ) {
    return null;
  }

  const setTypeKey = raw.set_type_id !== undefined && raw.set_type_id !== null ? String(raw.set_type_id).trim() : '';
  const setType = setTypeKey ? (SET_TYPES[setTypeKey] ?? setTypeKey) : null;

  const out: Record<string, unknown> = { exercise: exerciseName };
  if (exerciseType) out.exercise_type = exerciseType;
  if (setType) out.set_type = setType;
  if (weightKg !== null) out.weight_kg = weightKg;
  if (reps !== null) out.reps = reps;
  if (rir !== null && rir >= 0) out.rir = round2(rir);
  if (rpe !== null && rpe > 0) out.rpe = round2(rpe);
  if (durationS !== null && durationS > 0) out.duration_s = Math.round(durationS);
  if (distanceM !== null && distanceM > 0) out.distance_m = round2(distanceM);
  if (prType) out.pr_type = prType;
  if (prLevel) out.pr_level = prLevel;
  if (prValue !== null && prType) out.pr_value = prValue;
  if (est1rm !== null && est1rm > 0) out.estimated_1rm_kg = est1rm;
  return out;
}

function mapExercises(exercises: LyftaExerciseRaw[] | null | undefined, unit: 'kg' | 'lb'): { sets: Record<string, unknown>[]; exerciseCount: number } {
  if (!Array.isArray(exercises)) return { sets: [], exerciseCount: 0 };
  const sets: Record<string, unknown>[] = [];
  let exerciseCount = 0;
  for (const ex of exercises) {
    if (!ex || typeof ex !== 'object') continue;
    const nameRaw = ex.excercise_name ?? ex.exercise_name;
    const name = typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : 'Unknown exercise';
    const exType = typeof ex.exercise_type === 'string' && ex.exercise_type.trim() ? ex.exercise_type.trim() : null;
    let addedForExercise = 0;
    if (Array.isArray(ex.sets)) {
      for (const s of ex.sets) {
        if (!s || typeof s !== 'object') continue;
        const mapped = mapSet(name, exType, s, unit);
        if (mapped) {
          sets.push(mapped);
          addedForExercise++;
        }
      }
    }
    if (addedForExercise > 0) exerciseCount++;
  }
  return { sets, exerciseCount };
}

export function mapLyftaWorkout(raw: LyftaWorkoutRaw): SourceWorkout | null {
  if (!raw || typeof raw !== 'object') return null;
  const providerId = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  if (!PROVIDER_ID_RE.test(providerId)) return null;

  const s = parseLyftaDate(raw.workout_perform_date);
  if (s === null) return null;

  const dur = parseLyftaDuration(raw.workout_duration);
  const e = dur !== null ? s + dur * 1000 : s;

  const unit: 'kg' | 'lb' = typeof raw.weight_unit === 'string' && raw.weight_unit.trim().toLowerCase() === 'lb' ? 'lb' : 'kg';
  const sport = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Strength Training';

  const { sets, exerciseCount } = mapExercises(raw.exercises, unit);
  const metrics: Record<string, number | string | boolean | null> = {};
  const totalVol = toKg(parseNum(raw.total_volume ?? raw.totalLiftedWeight), unit);
  if (totalVol !== null && totalVol > 0) metrics.total_volume_kg = totalVol;
  const bodyWeight = toKg(parseNum(raw.body_weight), unit);
  if (bodyWeight !== null && bodyWeight > 0) metrics.body_weight_kg = bodyWeight;
  if (exerciseCount > 0) metrics.exercise_count = exerciseCount;
  if (sets.length > 0) metrics.set_count = sets.length;

  return {
    providerId,
    s,
    e,
    actName: 'Traditional Strength Training',
    sport,
    dur,
    sets: sets.length ? sets : undefined,
    metrics: Object.keys(metrics).length ? metrics : undefined,
  };
}
