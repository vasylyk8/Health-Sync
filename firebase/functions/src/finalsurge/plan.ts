/**
 * Turns a stored Final Surge workout (its raw list row and builder steps, kept whole by the sync) into the plan the
 * AI reads. Field meanings come from the owner's real data (scripts/finalsurge-shapes.mjs, names and formats only):
 * - list row: workout_date "YYYY-MM-DDT00:00:00", workout_time "hh:mm:ss", name, description (the coach's text),
 *   Activities[] with activity_type_name ("Run", "Rest Day"...), activity_sub_type_name ("Long Run"...),
 *   planned_amount + planned_amount_type ("km"), planned_duration (seconds), workout_status_text ("Planned"/"Completed").
 * - steps: target_options[0].steps[], each { type "step"|"repeat", intensity WARMUP|ACTIVE|REST|COOLDOWN,
 *   durationType TIME|DISTANCE|OPEN, duration "m:ss"|"mm:ss"|"h:mm:ss", durationDist + distUnit "m"|"km"|"mi",
 *   repeats, comments, target[] { targetType open|hr|pace, targetLow, targetHigh, targetOption "min/km", zone, zoneBased },
 *   data[] (the steps inside a repeat) }.
 * Anything not recognised is passed through as Final Surge wrote it rather than guessed.
 */
import type { PlannedWorkoutDoc } from './store.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const parse = (j: string | null): unknown => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

const UNIT_M: Record<string, number> = { m: 1, km: 1000, mi: 1609.344, yd: 0.9144 };

/** "m:ss", "mm:ss" or "h:mm:ss" to seconds. */
export function clockSeconds(v: unknown): number | null {
  const s = str(v);
  if (!s || !/^\d{1,3}(:\d{1,2}){1,2}$/.test(s)) return null;
  return s.split(':').map(Number).reduce((acc, n) => acc * 60 + n, 0);
}

export interface PlanTarget {
  type: string;
  low: string | number | null;
  high: string | number | null;
  unit: string | null;
  zone: number | null;
  /** True when the service stored the range high-to-low (e.g. 152-148) and it was put in order. */
  order_fixed?: true;
  /** Set when the plan service itself turned the coach's relative target (e.g. % of threshold) into this absolute one. */
  resolved_by?: 'Intervals.icu';
  /** The coach's original target this was resolved from, as text (e.g. "90-95 %lthr"). */
  resolved_from?: string;
}

export interface PlanStep {
  kind: 'step' | 'repeat';
  intensity: string | null;
  name: string | null;
  duration:
    | { type: 'time'; text: string; seconds: number | null }
    | { type: 'distance'; value: number; unit: string; meters: number | null }
    | { type: 'open' }
    | { type: string; text: string | null };
  targets: PlanTarget[];
  repeats?: number;
  steps?: PlanStep[];
  /** The coach's note on this step, verbatim. */
  note: string | null;
  /** The other dimension of the step as the plan service estimated it (not the coach's target). */
  estimate?: { seconds?: number; meters?: number; by: 'Intervals.icu' };
  /** The target rises or falls across the step (a ramp) rather than holding steady. */
  ramp?: true;
  /** Longer than 6 hours: probably a typing slip in the plan (e.g. "400m" read as 400 minutes). */
  suspect_duration?: true;
}

function target(t: unknown): PlanTarget | null {
  if (!isObj(t)) return null;
  const type = str(t.targetType)?.toLowerCase() ?? null;
  if (!type || type === 'open') return null;
  const zone = t.zoneBased === true ? num(t.zone) : null;
  const low = str(t.targetLow), high = str(t.targetHigh);
  if (type === 'hr') {
    const a = num(low), b = num(high);
    // Final Surge keeps a range typed high-to-low as written (seen: 152-148). A range is the same either way round.
    if (a !== null && b !== null && a > b) return { type: 'heart_rate', low: b, high: a, unit: 'bpm', zone, order_fixed: true };
    return { type: 'heart_rate', low: a, high: b, unit: 'bpm', zone };
  }
  if (type === 'pace') return { type: 'pace', low, high, unit: str(t.targetOption) ?? null, zone };
  return { type, low, high, unit: str(t.targetOption), zone };
}

function duration(s: Obj): PlanStep['duration'] {
  const type = str(s.durationType)?.toUpperCase();
  if (type === 'TIME') { const text = str(s.duration) ?? ''; return { type: 'time', text, seconds: clockSeconds(text) }; }
  if (type === 'DISTANCE') {
    const value = num(s.durationDist), unit = str(s.distUnit);
    if (value !== null && unit) return { type: 'distance', value, unit, meters: UNIT_M[unit] ? round(value * UNIT_M[unit]!, 0) : null };
  }
  if (type === 'OPEN') return { type: 'open' };
  return { type: (type ?? 'unknown').toLowerCase(), text: str(s.duration) };
}

function step(s: unknown, depth = 0): PlanStep | null {
  if (!isObj(s) || depth > 4) return null;
  const kind = str(s.type)?.toLowerCase() === 'repeat' ? 'repeat' : 'step';
  const out: PlanStep = {
    kind, intensity: str(s.intensity)?.toLowerCase() ?? null, name: str(s.name), duration: duration(s),
    targets: (Array.isArray(s.target) ? s.target : []).map(target).filter((t): t is PlanTarget => t !== null),
    note: str(s.comments),
  };
  if (kind === 'repeat') {
    out.repeats = num(s.repeats) ?? 1;
    out.steps = (Array.isArray(s.data) ? s.data : []).map((x) => step(x, depth + 1)).filter((x): x is PlanStep => x !== null);
    // A repeat's own duration fields describe nothing (its children carry them).
    out.duration = { type: 'open' };
  }
  return out;
}

export interface PlannedWorkout {
  /** Which training-plan service the plan came from (more services can be added behind the same tools). */
  source: 'final_surge' | 'intervals_icu';
  id: string;
  date: string;
  time: string | null;
  title: string | null;
  sport: string | null;
  sub_type: string | null;
  is_rest_day: boolean;
  is_race: boolean;
  coach_assigned: boolean;
  status: string | null;
  /** The coach's description, verbatim. */
  coach_notes: string | null;
  planned_distance: { value: number; unit: string; meters: number | null } | null;
  planned_duration_s: number | null;
  /** Whole-workout target (e.g. heart rate or pace) when the coach set one. */
  workout_target: string | null;
  /** A heart-rate range written in the coach's notes (e.g. "пульс 136-144"), only when it is unambiguous. */
  notes_hr_target: { low: number; high: number; unit: 'bpm'; from: 'coach_notes'; text: string } | null;
  steps: PlanStep[];
  first_seen_at: string;
  edits_since_first_seen: number;
  /** Intervals.icu: structured (steps), or text_only (the coach wrote a description and maybe totals, no steps). */
  structure_status?: 'structured' | 'text_only';
  /** Intervals.icu races: A, B or C priority. */
  race_priority?: string;
  /** Intervals.icu's own totals computed from the steps (estimates, not the coach's targets). */
  estimated_totals?: { duration_s: number | null; distance_m: number | null; by: 'Intervals.icu' };
  /** Thresholds Intervals.icu used to resolve relative targets, as of when KROK read the plan. */
  resolved_with?: { lthr_bpm?: number; ftp_w?: number; threshold_pace?: string; read_at: string };
  /** The plan was changed after its day began: the version last seen before the day is used for comparisons. */
  changed_after_the_day?: true;
}

/** A workout the coach planned, as opposed to a completed activity a watch or app uploaded to Final Surge. */
export function isPlan(w: PlannedWorkout): boolean {
  return w.status !== 'Completed' || w.planned_distance !== null || w.planned_duration_s !== null || w.steps.length > 0
    || w.coach_notes !== null || w.coach_assigned || w.is_race || w.is_rest_day;
}

export function toPlannedWorkout(d: PlannedWorkoutDoc): PlannedWorkout {
  const row = isObj(parse(d.rowJson)) ? (parse(d.rowJson) as Obj) : {};
  const acts = Array.isArray(row.Activities) ? row.Activities.filter(isObj) : [];
  const act = acts[0] ?? {};
  const sport = str(act.activity_type_name);
  const amount = num(act.planned_amount), unit = str(act.planned_amount_type);
  const builder = parse(d.stepsJson);
  const option = isObj(builder) && Array.isArray(builder.target_options) ? builder.target_options.find(isObj) : undefined;
  return {
    source: 'final_surge',
    id: d.key,
    date: d.date,
    time: str(row.workout_time),
    title: str(row.name),
    sport,
    sub_type: str(act.activity_sub_type_name),
    is_rest_day: sport?.toLowerCase() === 'rest day',
    is_race: row.is_race === true,
    coach_assigned: row.coach_assigned === true,
    status: str(row.workout_status_text),
    coach_notes: str(row.description),
    planned_distance: amount !== null && amount > 0 && unit ? { value: amount, unit, meters: UNIT_M[unit] ? round(amount * UNIT_M[unit]!, 0) : null } : null,
    planned_duration_s: (() => { const s = num(act.planned_duration); return s !== null && s > 0 ? s : null; })(),
    workout_target: option ? str(option.target) : null,
    notes_hr_target: hrFromNotes(str(row.description)),
    steps: option && Array.isArray(option.steps) ? option.steps.map((s) => step(s)).filter((s): s is PlanStep => s !== null) : [],
    first_seen_at: new Date(d.firstSeenAt).toISOString(),
    edits_since_first_seen: d.history.length,
  };
}

/**
 * A heart-rate range in a coach's free text: a heart-rate word (pulse, HR, heart rate, пульс, ЧСС, Puls...) followed
 * closely by two numbers in 60-220 bpm. Only one such range may appear; anything else returns null and the note stays
 * text for the assistant to read.
 */
const HR_WORD = /(heart\s*rate|pulse|\bhr\b|\bbpm\b|пульс\w*|чсс|\bpuls\b|\bfc\b|frecuencia cardiaca|fréquence cardiaque)/iu;
const HR_RANGE = new RegExp(String.raw`${HR_WORD.source}[^\d\n]{0,15}(\d{2,3})\s*(?:-|–|—|to|до|bis|a)\s*(\d{2,3})`, 'giu');
export function hrFromNotes(text: string | null): PlannedWorkout['notes_hr_target'] {
  if (!text) return null;
  const found = [...text.matchAll(HR_RANGE)];
  if (found.length !== 1) return null;
  const m = found[0]!;
  let low = Number(m[2]), high = Number(m[3]);
  if (low > high) [low, high] = [high, low];
  if (low < 60 || high > 220 || high - low > 60) return null;
  return { low, high, unit: 'bpm', from: 'coach_notes', text: m[0].trim() };
}

/** Total planned time and distance of the structured steps (repeats multiplied), when every step has one. */
export function stepTotals(steps: PlanStep[]): { seconds: number | null; meters: number | null } {
  let seconds = 0, meters = 0, timeKnown = true, distKnown = true;
  const walk = (list: PlanStep[], times: number) => {
    for (const s of list) {
      if (s.kind === 'repeat') { walk(s.steps ?? [], times * (s.repeats ?? 1)); continue; }
      const dur = s.duration;
      if (dur.type === 'time' && 'seconds' in dur && dur.seconds !== null) { seconds += dur.seconds * times; distKnown = false; }
      else if (dur.type === 'distance' && 'meters' in dur && dur.meters !== null) { meters += dur.meters * times; timeKnown = false; }
      else { timeKnown = false; distKnown = false; }
    }
  };
  walk(steps, 1);
  return { seconds: timeKnown && seconds > 0 ? seconds : null, meters: distKnown && meters > 0 ? meters : null };
}
