/**
 * Workouts the user's AI designs and puts on the Apple Watch (create_watch_workout, docs/integrations/plans/apple-watch-workouts.md).
 *
 * The assistant sends the workout itself: a name, a day, and warm-up / repeat blocks / cool-down with a goal (time,
 * distance or open) and an optional heart-rate, pace, power or cadence range per step. Nothing is trusted: every field is
 * bounded here, free text is only the display name, and the result is the same WatchSpec the planned-workout path builds,
 * so the phone decodes one shape and the Watch is asked (supportsActivity / supportsGoal / supportsAlert) before anything
 * is scheduled. Nothing is stored beyond the queue entry, which is deleted like every other Watch entry.
 */
import { z } from 'zod';
import { specHash, type WatchActivity, type WatchAlert, type WatchBlock, type WatchGoal, type WatchSpec, type WatchStep } from './map.js';

export const CREATE_SPORTS = ['running', 'cycling', 'walking', 'hiking'] as const satisfies readonly WatchActivity[];
export const MAX_STEPS = 60;
const DEFAULT_HOUR = 6;

const goal = z.discriminatedUnion('type', [
  z.object({ type: z.literal('time'), seconds: z.number().int().min(5).max(6 * 3600).describe('Duration in seconds') }),
  z.object({ type: z.literal('distance'), meters: z.number().min(10).max(100_000).describe('Distance in metres') }),
  z.object({ type: z.literal('open').describe('No goal: the user ends the step with a tap') }),
]);

const alert = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heart_rate'), low: z.number().int().min(30).max(230), high: z.number().int().min(30).max(230) }).describe('Heart rate range in bpm'),
  z.object({ type: z.literal('power'), low: z.number().int().min(20).max(2000), high: z.number().int().min(20).max(2000) }).describe('Power range in watts'),
  z.object({ type: z.literal('cadence'), low: z.number().int().min(20).max(250), high: z.number().int().min(20).max(250) }).describe('Cadence range in steps (running) or revolutions (cycling) per minute'),
  z.object({ type: z.literal('pace'), fast_sec_per_km: z.number().int().min(120).max(1200), slow_sec_per_km: z.number().int().min(120).max(1200) }).describe('Pace range in seconds per km: fast is the quicker end (e.g. 270 for 4:30/km), slow the slower end'),
]);

const step = z.object({ purpose: z.enum(['work', 'recovery']), goal, alert: alert.optional() });
const edge = z.object({ goal, alert: alert.optional() });

export const createInputShape = {
  confirmed: z.literal(true).describe('Set true only after you have shown the user the workout (steps and targets) and they said yes'),
  name: z.string().min(1).max(60).describe('Shown in the Watch\'s Workout app'),
  sport: z.enum(CREATE_SPORTS),
  location: z.enum(['outdoor', 'indoor']).optional().describe('Default outdoor'),
  date: z.string().describe('Local calendar day, YYYY-MM-DD (today up to 14 days ahead)'),
  time: z.string().optional().describe('Local start time HH:MM (24 h). Default 06:00'),
  warmup: edge.optional(),
  blocks: z.array(z.object({ iterations: z.number().int().min(1).max(99), steps: z.array(step).min(1).max(20) })).min(1).max(20),
  cooldown: edge.optional(),
  replaces: z.string().max(80).optional().describe('workout_id of an earlier create_watch_workout to take off the Watch as this one goes on (use it to change a workout)'),
  timezone: z.string().optional().describe('IANA timezone (default: the user\'s phone timezone)'),
};
export const createInput = z.object(createInputShape).strict();
export type CreateArgs = z.infer<typeof createInput>;

export class CreateError extends Error {}

type AlertIn = z.infer<typeof alert>;

function toAlert(a: AlertIn | undefined): WatchAlert | undefined {
  if (!a) return undefined;
  if (a.type === 'pace') {
    if (a.fast_sec_per_km >= a.slow_sec_per_km) throw new CreateError('A pace range needs fast_sec_per_km lower than slow_sec_per_km.');
    // seconds per km to metres per second: the slow end is the low speed.
    return { type: 'speed', low: 1000 / a.slow_sec_per_km, high: 1000 / a.fast_sec_per_km };
  }
  if (a.low >= a.high) throw new CreateError(`A ${a.type.replace('_', ' ')} range needs low below high.`);
  return { type: a.type, low: a.low, high: a.high };
}

const toGoal = (g: z.infer<typeof goal>): WatchGoal =>
  g.type === 'time' ? { type: 'time', seconds: g.seconds } : g.type === 'distance' ? { type: 'distance', meters: g.meters } : { type: 'open' };

const toStep = (s: z.infer<typeof step>): WatchStep => {
  const a = toAlert(s.alert);
  return { purpose: s.purpose, goal: toGoal(s.goal), ...(a ? { alert: a } : {}) };
};

const toEdge = (e: z.infer<typeof edge> | undefined) => {
  if (!e) return undefined;
  const a = toAlert(e.alert);
  return { goal: toGoal(e.goal), ...(a ? { alert: a } : {}) };
};

/** Strips control characters and collapses spaces: the name is shown on the Watch and read back by assistants as data. */
export function cleanName(s: string): string {
  const noControls = [...s].map((c) => { const n = c.codePointAt(0)!; return n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029 || (n >= 0x200b && n <= 0x200f) || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) || n === 0xfeff ? ' ' : c; }).join('');
  return noControls.replace(/\s+/g, ' ').trim().slice(0, 60);
}

export interface CreateResult { spec: WatchSpec; stepCount: number; workoutId: string }

/** Validates the assistant's workout and builds the Watch spec. `today` is the user's local day (YYYY-MM-DD). */
export function toCreatedSpec(raw: unknown, today: string, maxDaysAhead: number): CreateResult {
  const parsed = createInput.safeParse(raw);
  if (!parsed.success) throw new CreateError(`The workout is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`);
  const a = parsed.data;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date) || new Date(a.date + 'T00:00:00Z').toISOString().slice(0, 10) !== a.date) throw new CreateError('date must be a real calendar day, YYYY-MM-DD.');
  const last = new Date(Date.parse(today + 'T00:00:00Z') + maxDaysAhead * 86_400_000).toISOString().slice(0, 10);
  if (a.date < today) throw new CreateError('That day has passed: only today and the next days can go on the Watch.');
  if (a.date > last) throw new CreateError(`The Watch takes workouts up to ${maxDaysAhead} days ahead (until ${last}).`);
  const m = a.time === undefined ? null : /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(a.time);
  if (a.time !== undefined && !m) throw new CreateError('time must be HH:MM in 24 hours.');
  const when = m ? { hour: Number(m[1]), minute: Number(m[2]) } : { hour: DEFAULT_HOUR, minute: 0 };
  const name = cleanName(a.name);
  if (!name) throw new CreateError('The workout needs a name.');

  const blocks: WatchBlock[] = a.blocks.map((b) => ({ iterations: b.iterations, steps: b.steps.map(toStep) }));
  const warmup = toEdge(a.warmup);
  const cooldown = toEdge(a.cooldown);
  const stepCount = blocks.reduce((n, b) => n + b.steps.length, 0) + (warmup ? 1 : 0) + (cooldown ? 1 : 0);
  if (stepCount > MAX_STEPS) throw new CreateError(`The workout has ${stepCount} steps; the Watch takes at most ${MAX_STEPS}.`);

  const spec: WatchSpec = {
    version: 1, displayName: name, activity: a.sport, location: a.location ?? 'outdoor', date: a.date, ...when,
    ...(warmup ? { warmup } : {}), blocks, ...(cooldown ? { cooldown } : {}),
  };
  // Same content gives the same id, so sending it twice replaces instead of adding a second copy; any change is a new workout.
  const workoutId = `ai-${specHash(JSON.stringify(spec)).slice(0, 16)}`;
  return { spec, stepCount, workoutId };
}
