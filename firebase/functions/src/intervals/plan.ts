/**
 * Turns a stored Intervals.icu calendar event into the plan the AI reads. Field meanings come from real events read
 * from the owner's test account on 10 Dec 2026 (docs/INTERVALS.md, names and formats only):
 * - event: id (int), category WORKOUT | RACE_A | RACE_B | RACE_C, type (Run, Ride, Swim...), name, description (the
 *   coach's text, also Intervals.icu's workout syntax), start_date_local "YYYY-MM-DDTHH:MM:SS" without offset
 *   (00:00:00 when no time was set), moving_time (s), distance (m), athlete_id, created_by_id, workout_doc.
 * - workout_doc (null for races): steps[], each either a repeat { reps, text, steps[] } or a step with duration (s),
 *   distance (m), warmup / cooldown / ramp flags, text, and targets hr | power | pace | cadence as
 *   { value } or { start, end } with units (%lthr, %hr, hr_zone, %ftp, power_zone, w, %pace, pace_zone, secs/km...).
 *   Read with resolve=true, Intervals.icu adds absolute versions next to them: _hr (bpm), _power (W), _pace (metres
 *   per second), and for timed steps _distance (its estimate). A step the coach wrote as a distance carries `distance`;
 *   its `duration` is then Intervals.icu's estimate. The doc also holds lthr, ftp and threshold_pace (m/s) used.
 * Anything not recognised is left out rather than guessed; the coach's text is always passed on.
 */
import type { PlannedWorkoutDoc } from '../finalsurge/store.js';
import { hrFromNotes, type PlanStep, type PlanTarget, type PlannedWorkout } from '../finalsurge/plan.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const parse = (j: string | null): unknown => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

export const DATE_LOCAL = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
/** A step longer than this is almost certainly a typing slip ("400m" is 400 minutes in Intervals.icu's syntax). */
const SUSPECT_S = 6 * 3600;

/** Seconds as m:ss or h:mm:ss. */
export function clock(s: number): string {
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}
/** Metres per second as a pace per km ("4:30"). */
const perKm = (mps: number) => clock(1000 / mps);

/** The coach's value or range ({value} or {start,end}) as low/high in order. */
function lowHigh(t: Obj): { low: number; high: number } | null {
  const a = num(t.start), b = num(t.end), v = num(t.value);
  if (a !== null && b !== null) return a <= b ? { low: a, high: b } : { low: b, high: a };
  if (v !== null) return { low: v, high: v };
  return null;
}
const rangeText = (r: { low: number; high: number }, unit: string) => `${r.low === r.high ? r.low : `${r.low}-${r.high}`} ${unit}`;

const KIND: Record<string, string> = { hr: 'heart_rate', power: 'power', pace: 'pace', cadence: 'cadence' };

/** One target family of a step: the coach's original, plus the absolute value when Intervals.icu resolved it. */
function targetsOf(s: Obj, key: 'hr' | 'power' | 'pace' | 'cadence'): PlanTarget[] {
  const t = s[key];
  if (!isObj(t)) return [];
  const units = str(t.units)?.toLowerCase() ?? null;
  const r = lowHigh(t);
  if (!r) return [];
  const out: PlanTarget[] = [];
  const kind = KIND[key]!;
  // Absolute targets the coach wrote directly.
  if (key === 'hr' && units === 'bpm') return [{ type: 'heart_rate', low: r.low, high: r.high, unit: 'bpm', zone: null }];
  if (key === 'power' && units === 'w') return [{ type: 'power', low: r.low, high: r.high, unit: 'W', zone: null }];
  if (key === 'cadence') return [{ type: 'cadence', low: r.low, high: r.high, unit: units ?? 'rpm', zone: null }];
  if (key === 'pace' && units && /^secs\/(km|mile|100m|100y|500m|400m|250m)$/.test(units)) {
    const per = units.slice(5);
    // Fewer seconds per distance is faster: low is the fast end.
    return [{ type: 'pace', low: clock(r.low), high: clock(r.high), unit: per === 'km' ? 'min/km' : per === 'mile' ? 'min/mi' : `min/${per}`, zone: null }];
  }
  // Zones and percentages: kept as the coach wrote them.
  if (units && /_zone$/.test(units)) out.push({ type: `${kind}_zone`, low: r.low, high: r.high, unit: null, zone: r.low === r.high ? r.low : null });
  else out.push({ type: `${kind}_relative`, low: r.low, high: r.high, unit: units, zone: null });
  // Intervals.icu's own conversion with the athlete's thresholds.
  const res = s[`_${key}`];
  const rr = isObj(res) ? lowHigh(res) : null;
  if (rr) {
    const from = rangeText(r, units ?? '');
    if (key === 'hr') out.push({ type: 'heart_rate', low: round(rr.low), high: round(rr.high), unit: 'bpm', zone: null, resolved_by: 'Intervals.icu', resolved_from: from });
    else if (key === 'power') out.push({ type: 'power', low: round(rr.low), high: round(rr.high), unit: 'W', zone: null, resolved_by: 'Intervals.icu', resolved_from: from });
    else if (key === 'pace' && rr.low > 0) {
      // Metres per second: the higher speed is the faster (smaller) pace.
      out.push({ type: 'pace', low: perKm(rr.high), high: perKm(rr.low), unit: 'min/km', zone: null, resolved_by: 'Intervals.icu', resolved_from: from });
    }
  }
  return out;
}

function step(s: unknown, depth = 0): PlanStep | null {
  if (!isObj(s) || depth > 4) return null;
  const text = str(s.text);
  if (Array.isArray(s.steps)) {
    const reps = num(s.reps);
    return {
      kind: 'repeat', intensity: null, name: text, duration: { type: 'open' }, targets: [], note: null,
      repeats: reps !== null && reps >= 1 ? Math.round(reps) : 1,
      steps: s.steps.map((x) => step(x, depth + 1)).filter((x): x is PlanStep => x !== null),
    };
  }
  const dist = num(s.distance), dur = num(s.duration);
  const out: PlanStep = {
    kind: 'step', intensity: s.warmup === true ? 'warmup' : s.cooldown === true ? 'cooldown' : null, name: text,
    duration: { type: 'open' }, targets: (['hr', 'power', 'pace', 'cadence'] as const).flatMap((k) => targetsOf(s, k)), note: null,
  };
  if (dist !== null && dist > 0) {
    // The coach wrote a distance; Intervals.icu's duration for it is an estimate.
    out.duration = { type: 'distance', value: round(dist, 1), unit: 'm', meters: round(dist, 1) };
    if (dur !== null && dur > 0) out.estimate = { seconds: round(dur), by: 'Intervals.icu' };
  } else if (dur !== null && dur > 0) {
    out.duration = { type: 'time', text: clock(dur), seconds: round(dur) };
    const est = num(s._distance);
    if (est !== null && est > 0) out.estimate = { meters: round(est), by: 'Intervals.icu' };
    if (dur > SUSPECT_S) out.suspect_duration = true;
  }
  if (s.ramp === true) out.ramp = true;
  return out;
}

export interface IntervalsEvent extends Obj { id: number | string; start_date_local: string; category: string }

/** The version of the event used: the one seen before the day when the coach changed it afterwards. */
function eventOf(d: PlannedWorkoutDoc, preferPreDay: boolean): { ev: Obj; changedAfter: boolean } {
  const cur = parse(d.rowJson);
  const pre = d.preDay ? parse(d.preDay.rowJson) : null;
  const changedAfter = !!d.preDay && !!d.planHash && d.preDay.planHash !== d.planHash;
  if (preferPreDay && changedAfter && isObj(pre)) return { ev: pre, changedAfter };
  return { ev: isObj(cur) ? cur : {}, changedAfter };
}

/**
 * The plan as the AI sees it. preferPreDay: for comparisons with what was done, use the version last seen before the
 * plan's day (a coach edit after the workout must not rewrite what was prescribed).
 */
export function toIntervalsPlan(d: PlannedWorkoutDoc, preferPreDay = false): PlannedWorkout {
  const { ev, changedAfter } = eventOf(d, preferPreDay);
  const m = DATE_LOCAL.exec(String(ev.start_date_local ?? ''));
  const time = m && `${m[2]}:${m[3]}` !== '00:00' ? `${m[2]}:${m[3]}` : null;
  const category = str(ev.category) ?? '';
  const doc = isObj(ev.workout_doc) ? ev.workout_doc : null;
  const steps = doc && Array.isArray(doc.steps) ? doc.steps.map((s) => step(s)).filter((s): s is PlanStep => s !== null) : [];
  const description = str(ev.description);
  const movingS = num(ev.moving_time), distM = num(ev.distance);
  const structured = steps.length > 0;
  const athlete = str(ev.athlete_id), creator = str(ev.created_by_id);
  const lthr = doc ? num(doc.lthr) : null, ftp = doc ? num(doc.ftp) : null, tpace = doc ? num(doc.threshold_pace) : null;
  const usedResolved = JSON.stringify(steps).includes('"resolved_by"');
  const out: PlannedWorkout = {
    source: 'intervals_icu',
    id: d.key,
    date: d.date,
    time,
    title: str(ev.name),
    sport: str(ev.type),
    sub_type: null,
    is_rest_day: false,
    is_race: category.startsWith('RACE_'),
    // Written by someone other than the athlete: their coach (or a plan applied by one).
    coach_assigned: !!athlete && !!creator && athlete !== creator,
    status: null,
    coach_notes: description,
    // Totals the coach typed (no steps); with steps, Intervals.icu computes them and they go in estimated_totals.
    planned_distance: !structured && distM !== null && distM > 0 ? { value: round(distM / 1000, 2), unit: 'km', meters: round(distM) } : null,
    planned_duration_s: !structured && movingS !== null && movingS > 0 ? round(movingS) : null,
    workout_target: null,
    notes_hr_target: hrFromNotes(description),
    steps,
    first_seen_at: new Date(d.firstSeenAt).toISOString(),
    edits_since_first_seen: d.history.length,
  };
  if (!out.is_race) out.structure_status = structured ? 'structured' : 'text_only';
  if (out.is_race) out.race_priority = category.slice(5);
  if (structured && ((movingS ?? 0) > 0 || (distM ?? 0) > 0)) {
    out.estimated_totals = { duration_s: movingS && movingS > 0 ? round(movingS) : null, distance_m: distM && distM > 0 ? round(distM) : null, by: 'Intervals.icu' };
  }
  if (usedResolved && (lthr !== null || ftp !== null || tpace !== null)) {
    out.resolved_with = { ...(lthr !== null ? { lthr_bpm: lthr } : {}), ...(ftp !== null ? { ftp_w: ftp } : {}),
      ...(tpace !== null && tpace > 0 ? { threshold_pace: `${perKm(tpace)} /km` } : {}), read_at: new Date(d.updatedAt).toISOString() };
  }
  if (changedAfter) out.changed_after_the_day = true;
  return out;
}
