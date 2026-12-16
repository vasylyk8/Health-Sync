/**
 * Turns a stored planned workout (as the plan tools read it) into the structured workout the iPhone hands to the Apple
 * Watch through WorkoutKit (docs/integrations/plans/apple-watch-workouts.md). The phone only decodes this shape into
 * WorkoutKit types; every decision about what can go on the Watch is made here, where it is tested.
 *
 * Nothing is guessed: a step the Watch cannot hold as written stops the send with a reason, and a target the Watch
 * cannot alert on (zones, % of threshold) is left out and named in `leftOut`, so the assistant can tell the user exactly
 * what is on the Watch.
 */
import { createHash } from 'node:crypto';
import type { PlanStep, PlanTarget, PlannedWorkout } from '../finalsurge/plan.js';

export type WatchGoal = { type: 'time'; seconds: number } | { type: 'distance'; meters: number } | { type: 'open' };
/** heart_rate in bpm, speed in metres per second, power in watts, cadence in steps or revolutions per minute. */
export interface WatchAlert { type: 'heart_rate' | 'speed' | 'power' | 'cadence'; low: number; high: number }
export interface WatchStep { purpose: 'work' | 'recovery'; goal: WatchGoal; alert?: WatchAlert }
export interface WatchBlock { iterations: number; steps: WatchStep[] }
export type WatchActivity = 'running' | 'cycling' | 'walking' | 'hiking';

export interface WatchSpec {
  version: 1;
  /** Shown in the Watch's Workout app. */
  displayName: string;
  activity: WatchActivity;
  location: 'outdoor' | 'indoor';
  /** Local calendar day and time the workout is scheduled for on the Watch. */
  date: string;
  hour: number;
  minute: number;
  warmup?: { goal: WatchGoal; alert?: WatchAlert };
  blocks: WatchBlock[];
  cooldown?: { goal: WatchGoal; alert?: WatchAlert };
}

export class WatchMapError extends Error {
  constructor(readonly code: 'rest_day' | 'unsupported_sport' | 'unsupported_step' | 'too_long', message: string) { super(message); }
}

/** WorkoutKit custom workouts (iOS 17 / watchOS 10) support these; swimming and others are not offered (unverified on watchOS 10). */
const SPORTS: [RegExp, WatchActivity][] = [
  [/^(run|trail ?run|treadmill|virtual ?run)/i, 'running'],
  [/^(bike|ride|cycl|virtual ?ride|mountain ?bike|gravel|e-?bike)/i, 'cycling'],
  [/^walk/i, 'walking'],
  [/^hike/i, 'hiking'],
];
const INDOOR = /virtual|indoor|treadmill|trainer/i;
const MAX_STEPS = 60;
const MAX_ITERATIONS = 99;
/** When the plan has no time of day: early morning, so it is waiting on the Watch before most people train. */
const DEFAULT_HOUR = 6;

const UNIT_M: Record<string, number> = { km: 1000, mi: 1609.344, m: 1, '100m': 100, '400m': 400, '500m': 500 };

/** "m:ss" (or "h:mm:ss") per km or per mile to metres per second. */
export function paceToSpeed(pace: unknown, unit: string | null): number | null {
  if (typeof pace !== 'string' && typeof pace !== 'number') return null;
  const s = String(pace).trim();
  if (!/^\d{1,3}(:\d{1,2}){1,2}$/.test(s)) return null;
  const seconds = s.split(':').map(Number).reduce((a, n) => a * 60 + n, 0);
  const per = /^min\/(.+)$/.exec(unit ?? '')?.[1];
  const meters = per ? UNIT_M[per] : undefined;
  if (!seconds || !meters) return null;
  return Math.round((meters / seconds) * 1000) / 1000;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

function describeTarget(t: PlanTarget): string {
  const range = t.low !== null && t.high !== null ? `${t.low}-${t.high}` : String(t.low ?? t.high ?? '');
  return [t.type.replace(/_/g, ' '), t.zone !== null ? `zone ${t.zone}` : range, t.unit ?? ''].filter(Boolean).join(' ').trim();
}

/** The Watch alerts on absolute ranges only; anything else is reported as left out, never converted by KROK. */
function alertOf(t: PlanTarget): WatchAlert | null {
  const lo = num(t.low), hi = num(t.high);
  if (t.type === 'heart_rate' && t.unit === 'bpm' && lo !== null && hi !== null && lo >= 30 && hi <= 250) return { type: 'heart_rate', low: Math.min(lo, hi), high: Math.max(lo, hi) };
  if (t.type === 'power' && t.unit === 'W' && lo !== null && hi !== null && lo > 0) return { type: 'power', low: Math.min(lo, hi), high: Math.max(lo, hi) };
  if (t.type === 'cadence' && lo !== null && hi !== null && lo > 0 && /^(rpm|spm|cadence)?$/i.test(t.unit ?? '')) return { type: 'cadence', low: Math.min(lo, hi), high: Math.max(lo, hi) };
  if (t.type === 'pace') {
    const a = paceToSpeed(t.low, t.unit), b = paceToSpeed(t.high, t.unit);
    if (a !== null && b !== null) return { type: 'speed', low: Math.min(a, b), high: Math.max(a, b) };
  }
  return null;
}

function goalOf(s: PlanStep, label: string): WatchGoal {
  const d = s.duration;
  if (d.type === 'time' && 'seconds' in d && d.seconds !== null && d.seconds > 0) return { type: 'time', seconds: d.seconds };
  if (d.type === 'distance' && 'meters' in d && d.meters !== null && d.meters > 0) return { type: 'distance', meters: d.meters };
  if (d.type === 'open') return { type: 'open' };
  throw new WatchMapError('unsupported_step', `${label} has a length the Watch can't use as written (${JSON.stringify(d)}).`);
}

const RECOVERY = /^(rest|recover|recovery)$/;

interface Built { step: WatchStep; leftOut: string[] }

function buildStep(s: PlanStep, label: string): Built {
  if (s.suspect_duration) throw new WatchMapError('unsupported_step', `${label} is longer than 6 hours, probably a typing slip in the plan; fix it in the plan first.`);
  const goal = goalOf(s, label);
  const leftOut: string[] = [];
  let alert: WatchAlert | undefined;
  let used: PlanTarget | undefined;
  for (const t of s.targets) {
    const a = s.ramp ? null : alertOf(t);
    if (a && !alert) { alert = a; used = t; }
  }
  for (const t of s.targets) {
    if (t === used) continue;
    // The coach's relative target that the plan service itself turned into the absolute range now on the Watch.
    if (used?.resolved_from && /_(relative|zone)$/.test(t.type) && t.type.startsWith(`${used.type}_`)) continue;
    const why = s.ramp ? 'a ramp: the target changes across the step' : alertOf(t) ? 'the Watch alerts on one target per step' : 'the Watch alerts on absolute ranges only';
    leftOut.push(`${label}: ${describeTarget(t)} (${why})`);
  }
  return { step: { purpose: RECOVERY.test(s.intensity ?? '') ? 'recovery' : 'work', goal, ...(alert ? { alert } : {}) }, leftOut };
}

function repeatsOf(s: PlanStep, label: string): number {
  const n = Math.round(s.repeats ?? 1);
  if (!Number.isFinite(n) || n < 1) throw new WatchMapError('unsupported_step', `${label} repeats ${s.repeats} times; fix it in the plan first.`);
  if (n > MAX_ITERATIONS) throw new WatchMapError('too_long', `${label} repeats ${n} times; the Watch takes at most ${MAX_ITERATIONS}.`);
  return n;
}

/** A repeat inside a repeat is written out in full (the Watch holds one level of repeats); left-out targets are named once. */
function flatten(list: PlanStep[], label: string, leftOut: string[]): WatchStep[] {
  const out: WatchStep[] = [];
  list.forEach((s, i) => {
    const l = `${label}.${i + 1}`;
    if (s.kind === 'repeat') {
      const n = repeatsOf(s, l);
      const inner = flatten(s.steps ?? [], l, leftOut);
      for (let r = 0; r < n; r++) out.push(...inner);
      if (out.length > MAX_STEPS) throw new WatchMapError('too_long', `The workout has more than ${MAX_STEPS} steps after repeats inside repeats are written out; the Watch takes at most ${MAX_STEPS}.`);
    } else {
      const b = buildStep(s, l);
      leftOut.push(...b.leftOut);
      out.push(b.step);
    }
  });
  return out;
}

export interface MapResult { spec: WatchSpec; leftOut: string[]; stepCount: number }

export function toWatchSpec(p: PlannedWorkout): MapResult {
  if (p.is_rest_day) throw new WatchMapError('rest_day', 'This is a rest day: there is nothing to put on the Watch.');
  const activity = SPORTS.find(([re]) => p.sport && re.test(p.sport))?.[1];
  if (!activity) throw new WatchMapError('unsupported_sport', `The Watch takes structured running, cycling, walking and hiking workouts; this plan's sport is ${p.sport ?? 'not set'}.`);
  const location: WatchSpec['location'] = INDOOR.test(`${p.sport ?? ''} ${p.sub_type ?? ''}`) ? 'indoor' : 'outdoor';
  const [hh, mm] = /^(\d{1,2}):(\d{2})/.exec(p.time ?? '')?.slice(1).map(Number) ?? [];
  const when = hh !== undefined && mm !== undefined && hh < 24 && mm < 60 && (hh !== 0 || mm !== 0) ? { hour: hh, minute: mm } : { hour: DEFAULT_HOUR, minute: 0 };
  const displayName = (p.title ?? p.sub_type ?? p.sport ?? 'Planned workout').slice(0, 60);
  const base = { version: 1 as const, displayName, activity, location, date: p.date, ...when };
  const leftOut: string[] = [];

  if (!p.steps.length) {
    // No structure: one step with the coach's total, as planned.
    const goal: WatchGoal = p.planned_distance?.meters ? { type: 'distance', meters: p.planned_distance.meters }
      : p.planned_duration_s ? { type: 'time', seconds: p.planned_duration_s } : { type: 'open' };
    if (goal.type === 'distance' && p.planned_duration_s) leftOut.push(`Planned duration ${Math.round(p.planned_duration_s / 60)} min (the Watch holds one goal per step; the planned distance is on the Watch)`);
    return { spec: { ...base, blocks: [{ iterations: 1, steps: [{ purpose: 'work', goal }] }] }, leftOut, stepCount: 1 };
  }

  const steps = [...p.steps];
  let warmup: WatchSpec['warmup'];
  let cooldown: WatchSpec['cooldown'];
  const first = steps[0]!, last = steps[steps.length - 1]!;
  if (first.kind === 'step' && first.intensity === 'warmup') {
    const b = buildStep(first, 'Warm-up');
    warmup = { goal: b.step.goal, ...(b.step.alert ? { alert: b.step.alert } : {}) };
    leftOut.push(...b.leftOut);
    steps.shift();
  }
  if (steps.length && last.kind === 'step' && last.intensity === 'cooldown') {
    const b = buildStep(last, 'Cool-down');
    cooldown = { goal: b.step.goal, ...(b.step.alert ? { alert: b.step.alert } : {}) };
    leftOut.push(...b.leftOut);
    steps.pop();
  }

  const blocks: WatchBlock[] = [];
  let open: WatchBlock | null = null;
  steps.forEach((s, i) => {
    const label = `Step ${i + (warmup ? 2 : 1)}`;
    if (s.kind === 'repeat') {
      open = null;
      const iterations = repeatsOf(s, label);
      const inner = flatten(s.steps ?? [], label, leftOut);
      if (!inner.length) return;
      blocks.push({ iterations, steps: inner });
    } else {
      const b = buildStep(s, label);
      leftOut.push(...b.leftOut);
      if (!open) { open = { iterations: 1, steps: [] }; blocks.push(open); }
      open.steps.push(b.step);
    }
  });
  if (!blocks.length && !warmup && !cooldown) throw new WatchMapError('unsupported_step', 'The plan has no steps the Watch can use.');
  const stepCount = blocks.reduce((n, b) => n + b.steps.length, 0) + (warmup ? 1 : 0) + (cooldown ? 1 : 0);
  if (stepCount > MAX_STEPS) throw new WatchMapError('too_long', `The workout has ${stepCount} steps after repeats inside repeats are written out; the Watch takes at most ${MAX_STEPS}.`);
  return { spec: { ...base, ...(warmup ? { warmup } : {}), blocks, ...(cooldown ? { cooldown } : {}) }, leftOut, stepCount };
}

/** Same plan, same Watch entry: re-sending replaces it instead of adding a second copy. */
export function watchUuid(uid: string, planId: string): string {
  const h = createHash('sha256').update(`krok-watch\u0000${uid}\u0000${planId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

export const specHash = (json: string) => createHash('sha256').update(json).digest('hex').slice(0, 32);
