/**
 * One workout recorded more than once (the Apple Watch, a phone app such as Strava, and a service KROK reads directly
 * such as Polar) must be counted once. The only duplicate rule: used by get_workouts (and so compare_plan_to_actual),
 * get_workout, get_training_load, assess_race_readiness and the owner's insights profile. docs/DATA_CONTRACT.md,
 * "One workout recorded by several sources".
 *
 * Same session: different recorders, the same activity family, overlapping by more than half of the shorter one (a
 * recording typed "Other" matches any family only from 80% overlap). One recorder never duplicates itself: its
 * overlapping recordings are real sessions (doubles, multisport) and are all kept.
 *
 * Which copy is kept: an Apple Watch recording, then a service read directly, then any other Apple Health recording;
 * within a tier more detail, then the longer one, then the lower id. In a group of overlapping recordings the best one
 * decides the winning recorder, and every recording of that recorder in the group is kept (one long recording over two
 * shorter ones never costs a real workout). Another recorder's recording is dropped only when it matches a kept one.
 */
export interface Recording {
  id: string;
  /** Start and end, epoch ms. */
  s: number;
  e: number;
  activity: string;
  /** Display name of the source (for also_recorded_as). */
  source: string | null;
  /** The device or service that recorded it: Apple Health bundle id, or `provider:<name>`. Same recorder = never a duplicate. */
  recorder: string;
  /** 0 Apple Watch, 1 a service read directly, 2 any other Apple Health recording. Lower is kept. */
  tier: 0 | 1 | 2;
  /** How much the recording holds (heart rate, distance, statistics, laps, sets...); higher is kept. */
  detail: number;
}

const OVERLAP = 0.5;
/** A recording typed "Other" (or an unknown type) matches another activity only when it overlaps this much. */
const WILDCARD_OVERLAP = 0.8;

/** Apple activity names (the server's actName; providers map their sports to these) that are one kind of session. */
const FAMILIES: Record<string, string[]> = {
  running: ['Running', 'Track And Field', 'Wheelchair Run Pace'],
  walking: ['Walking', 'Hiking', 'Wheelchair Walk Pace'],
  cycling: ['Cycling', 'Hand Cycling'],
  strength: ['Traditional Strength Training', 'Functional Strength Training', 'Core Training', 'Cross Training'],
  snow: ['Cross Country Skiing', 'Downhill Skiing', 'Snow Sports', 'Snowboarding'],
  stairs: ['Stair Climbing', 'Stairs', 'Step Training'],
  dance: ['Dance', 'Cardio Dance', 'Social Dance'],
};
const FAMILY_OF = new Map(Object.entries(FAMILIES).flatMap(([f, names]) => names.map((n) => [n.toLowerCase(), f] as const)));

const isWildcard = (activity: string): boolean => {
  const a = activity.trim().toLowerCase();
  return a === '' || a === 'other' || a === 'unknown' || /^activity \d+$/.test(a);
};

/** The activity family of an Apple activity name (the name itself when it has no family). */
export const familyOf = (activity: string): string => {
  const a = activity.trim().toLowerCase();
  return FAMILY_OF.get(a) ?? a;
};

/**
 * An Apple Watch recording: the workout's device model is the Watch (any app on the Watch), as the phone decides it for
 * heart rate. Rows without a device fall back to Apple's own bundle id plus "Watch" in the source name. A source name
 * containing "watch" alone (Pixel Watch, ScanWatch, a "Garmin Watch" app) is not an Apple Watch.
 */
export function isAppleWatch(dev: string | null | undefined, bid: string | null | undefined, src: string | null | undefined): boolean {
  if (dev) return /^(apple )?watch(\d+,\d+)?$/i.test(dev.trim());
  return !!bid && bid.startsWith('com.apple.health') && !!src && /watch/i.test(src);
}

const better = (a: Recording, b: Recording): boolean => {
  if (a.tier !== b.tier) return a.tier < b.tier;
  if (a.detail !== b.detail) return a.detail > b.detail;
  if (a.e - a.s !== b.e - b.s) return a.e - a.s > b.e - b.s;
  return a.id < b.id;
};

const overlapOf = (a: Recording, b: Recording): number => Math.min(a.e, b.e) - Math.max(a.s, b.s);

/** True when two recordings are the same session. */
export function same(a: Recording, b: Recording): boolean {
  if (a.recorder === b.recorder) return false;
  const shorter = Math.min(a.e - a.s, b.e - b.s);
  const overlap = overlapOf(a, b);
  if (familyOf(a.activity) === familyOf(b.activity)) return overlap > OVERLAP * shorter;
  if (isWildcard(a.activity) || isWildcard(b.activity)) return overlap >= WILDCARD_OVERLAP * shorter && overlap > 0;
  return false;
}

/** Groups of recordings linked by `same` (connected components), each in start order. */
function groupsOf<T extends Recording>(items: T[]): T[][] {
  const sorted = [...items].sort((a, b) => a.s - b.s || (a.id < b.id ? -1 : 1));
  const parent = sorted.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j]!.s < sorted[i]!.e; j++) {
      if (same(sorted[i]!, sorted[j]!)) parent[root(j)] = root(i);
    }
  }
  const byRoot = new Map<number, T[]>();
  sorted.forEach((r, i) => byRoot.set(root(i), [...(byRoot.get(root(i)) ?? []), r]));
  return [...byRoot.values()];
}

/** Maps each dropped recording's id to the id of the recording kept in its place. */
export function duplicateOf<T extends Recording>(items: T[]): Map<string, string> {
  const keptBy = new Map<string, string>();
  for (const g of groupsOf(items)) {
    if (g.length < 2) continue;
    const best = g.reduce((b, r) => (better(r, b) ? r : b));
    const kept = g.filter((r) => r.recorder === best.recorder);
    const rest: T[] = [];
    for (const r of g) {
      if (r.recorder === best.recorder) continue;
      const matches = kept.filter((k) => same(k, r));
      if (!matches.length) {
        rest.push(r);
        continue;
      }
      // Listed under the kept recording it overlaps most (the earlier one on a tie).
      const into = matches.reduce((m, k) => (overlapOf(k, r) > overlapOf(m, r) ? k : m));
      keptBy.set(r.id, into.id);
    }
    // What matched no kept recording may still duplicate itself among the others (a third source): same rule again.
    for (const [id, into] of duplicateOf(rest)) keptBy.set(id, into);
  }
  return keptBy;
}

const finite = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
const nonEmpty = (x: unknown): boolean => Array.isArray(x) && x.length > 0;

/** Laps or splits: Apple's lap events, or a service's own laps. */
export const hasLaps = (extra: Record<string, unknown>): boolean =>
  nonEmpty(extra.laps) || (Array.isArray(extra.ev) && extra.ev.some((e) => !!e && typeof e === 'object' && (e as { type?: unknown }).type === 3));

/** Detail score from a workout's stored summary: heart rate, distance, energy, statistics, laps or splits, strength sets. */
export function detailOf(extra: Record<string, unknown>): number {
  const has = (k: string) => (finite(extra[k]) ? 1 : 0);
  const stats = extra.stats && typeof extra.stats === 'object' ? Object.keys(extra.stats as object).length : 0;
  return 10 * (has('hrAvg') + has('dist') + has('en')) + stats + (hasLaps(extra) ? 5 : 0) + (nonEmpty(extra.sets) ? 5 : 0);
}

/** A stored workout row (Apple Health or a provider's area) as a Recording. */
export function recordingOf(w: { id: string; s: number; e: number; src: string | null; bid: string | null; dev: string | null; extra: Record<string, unknown> }): Recording {
  const provider = typeof w.extra.provider === 'string' && w.extra.provider ? w.extra.provider : null;
  return {
    id: w.id, s: w.s, e: w.e,
    activity: typeof w.extra.actName === 'string' ? w.extra.actName : '',
    source: w.src,
    // Without a bundle id or a source name the recorder is unknown: each such recording counts as its own recorder.
    recorder: provider ? `provider:${provider}` : w.bid || w.src || `unknown:${w.id}`,
    tier: provider ? 1 : isAppleWatch(w.dev, w.bid, w.src) ? 0 : 2,
    detail: detailOf(w.extra),
  };
}

/** What a dropped copy carries that the kept one lacks (attached to the kept one, labelled with its source). */
export function extrasOf(extra: Record<string, unknown>, kept: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (nonEmpty(extra.sets)) out.push('strength_sets');
  if (hasLaps(extra) && !hasLaps(kept)) out.push('laps');
  if (extra.metrics && typeof extra.metrics === 'object' && Object.keys(extra.metrics).length) out.push('provider_metrics');
  return out;
}

export const DUPLICATE_NOTE = 'One workout recorded by several sources (e.g. an Apple Watch and a phone app) is listed once: the Apple Watch recording is kept, then a service KROK reads directly, then any other copy; also_recorded_as names the other copies and what extra data they hold (get_workout shows it, labelled with its source). Never add the copies together.';
