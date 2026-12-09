/**
 * One workout recorded twice (an Apple Watch and a phone app such as Strava both writing it to Apple Health) must be
 * counted once. Shared by get_workouts (and so compare_plan_to_actual) and get_training_load.
 *
 * Two recordings are the same workout when they are the same activity, come from different sources, and overlap by more
 * than half of the shorter one. Recordings from one source never collapse: a device cannot record one session twice,
 * so overlap there means two real sessions (or a multisport split) and both are kept.
 *
 * The kept recording: an Apple Watch source first (the Watch wins over the iPhone and other apps), then the one with
 * more recorded detail, then the longer one, then the lower id (deterministic).
 */
export interface Recording {
  id: string;
  /** Start and end, epoch ms. */
  s: number;
  e: number;
  activity: string;
  source: string | null;
  /** How much the recording holds (heart rate, distance, statistics...); higher is kept. */
  detail: number;
}

const OVERLAP = 0.5;

const isWatch = (src: string | null): boolean => !!src && /watch/i.test(src);

function better(a: Recording, b: Recording): boolean {
  if (isWatch(a.source) !== isWatch(b.source)) return isWatch(a.source);
  if (a.detail !== b.detail) return a.detail > b.detail;
  if (a.e - a.s !== b.e - b.s) return a.e - a.s > b.e - b.s;
  return a.id < b.id;
}

function same(a: Recording, b: Recording): boolean {
  if (a.activity.toLowerCase() !== b.activity.toLowerCase()) return false;
  if ((a.source ?? '') === (b.source ?? '')) return false;
  const overlap = Math.min(a.e, b.e) - Math.max(a.s, b.s);
  return overlap > OVERLAP * Math.min(a.e - a.s, b.e - b.s);
}

/** Maps each dropped recording's id to the id of the recording kept in its place. */
export function duplicateOf<T extends Recording>(items: T[]): Map<string, string> {
  const sorted = [...items].sort((a, b) => a.s - b.s || (a.id < b.id ? -1 : 1));
  const keptBy = new Map<string, string>();
  const groups: T[][] = [];
  for (const r of sorted) {
    const g = groups.find((grp) => grp.some((o) => same(o, r)));
    if (g) g.push(r);
    else groups.push([r]);
  }
  for (const g of groups) {
    if (g.length < 2) continue;
    const keep = g.reduce((best, r) => (better(r, best) ? r : best));
    for (const r of g) if (r !== keep) keptBy.set(r.id, keep.id);
  }
  return keptBy;
}

/** Detail score from a workout's stored summary: heart rate, distance, energy and the number of statistics. */
export function detailOf(extra: Record<string, unknown>): number {
  const has = (k: string) => (typeof extra[k] === 'number' && Number.isFinite(extra[k] as number) ? 1 : 0);
  const stats = extra.stats && typeof extra.stats === 'object' ? Object.keys(extra.stats as object).length : 0;
  return 10 * (has('hrAvg') + has('dist') + has('en')) + stats;
}

export const DUPLICATE_NOTE = 'One workout recorded by two sources (e.g. an Apple Watch and a phone app) is listed once: the Apple Watch recording is kept, and also_recorded_as names the other copy. Never add the copies together.';
