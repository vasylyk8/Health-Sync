import type { WorkoutDataDoc } from '../store/types.js';
import type { WorkoutRow } from './lookup.js';

/**
 * One training session recorded more than once (an Apple Watch and a Garmin copy written by Garmin Connect, a phone app
 * and a watch...) must count once. Matching is deliberately conservative: two workouts are the same session only when the
 * sport, start, end, duration and (when both have one) distance all agree. Anything that merely overlaps stays visible and
 * is flagged as a possible duplicate, so a real workout is never hidden by a guess. Groups are formed against every member
 * (never chained through a third workout). Shared by every tool that lists, counts or totals workouts.
 */
export const SESSION_MATCH = {
  /** Starts at most this far apart (ms). */
  startMs: 3 * 60_000,
  /** Ends at most this far apart (ms). */
  endMs: 5 * 60_000,
  /** Durations differ by at most this fraction of the longer one. */
  durFraction: 0.15,
  /** Distances (when both recorded one) differ by at most this fraction of the longer one. */
  distFraction: 0.10,
  /** Same-sport workouts overlapping by more than this fraction of the shorter one, but not matched, are flagged. */
  possibleOverlap: 0.5,
} as const;

/** Extra time to read on each side of a range so a session whose copies straddle the boundary resolves the same way. */
export const SESSION_EDGE_MS = SESSION_MATCH.startMs;

export interface SessionWorkout {
  id: string;
  s: number;
  e: number;
  act: number | null;
  actName: string | null;
  durSec: number | null;
  distM: number | null;
  src: string | null;
  bid: string | null;
  dev: string | null;
}

export interface Session {
  /** The copy whose summary is shown and counted. */
  primary: SessionWorkout;
  /** Other recordings of the same session (never counted). */
  others: SessionWorkout[];
}

export interface Resolution {
  /** One entry per session, ordered by the primary's start. */
  sessions: Session[];
  /** Hidden copy id -> primary id. */
  copyOf: Map<string, string>;
  /** Primary id -> ids of other sessions it overlaps without matching (both shown, flagged). */
  possible: Map<string, string[]>;
}

/** HealthKit activity types that two devices may record differently for the same session. */
const FAMILY: Record<number, string> = {
  52: 'walk', 24: 'walk', // walking, hiking
  13: 'cycle', 74: 'cycle', // cycling, hand cycling
  50: 'strength', 20: 'strength', // traditional, functional strength training
};

export function sportFamily(w: Pick<SessionWorkout, 'act' | 'actName'>): string | null {
  if (w.act !== null) return FAMILY[w.act] ?? `a${w.act}`;
  return w.actName ? `n${w.actName.toLowerCase()}` : null;
}

const pos = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : null);
const durOf = (w: SessionWorkout): number => w.durSec ?? (w.e - w.s) / 1000;
const close = (a: number, b: number, fraction: number): boolean => Math.abs(a - b) <= fraction * Math.max(a, b);

export function toSessionWorkout(w: WorkoutRow): SessionWorkout {
  const x = w.extra;
  return {
    id: w.id, s: w.s, e: w.e,
    act: typeof x.act === 'number' && Number.isFinite(x.act) ? x.act : null,
    actName: typeof x.actName === 'string' ? x.actName : null,
    durSec: pos(x.dur), distM: pos(x.dist), src: w.src, bid: w.bid, dev: w.dev,
  };
}

/** True when two workouts are confidently the same session. */
export function sameSession(a: SessionWorkout, b: SessionWorkout): boolean {
  const fa = sportFamily(a);
  if (fa === null || fa !== sportFamily(b)) return false;
  if (Math.abs(a.s - b.s) > SESSION_MATCH.startMs || Math.abs(a.e - b.e) > SESSION_MATCH.endMs) return false;
  if (!close(durOf(a), durOf(b), SESSION_MATCH.durFraction)) return false;
  if (a.distM !== null && b.distM !== null && !close(a.distM, b.distM, SESSION_MATCH.distFraction)) return false;
  return true;
}

function overlapsMostly(a: SessionWorkout, b: SessionWorkout): boolean {
  const fa = sportFamily(a);
  if (fa === null || fa !== sportFamily(b)) return false;
  const shorter = Math.min(a.e - a.s, b.e - b.s);
  return shorter > 0 && Math.min(a.e, b.e) - Math.max(a.s, b.s) > SESSION_MATCH.possibleOverlap * shorter;
}

/** How much raw data a recording has: the useful streams first, then the number of points. */
export function rawRichness(doc: WorkoutDataDoc | null): number {
  if (!doc) return 0;
  const useful = ['HeartRate', 'route', 'DistanceWalkingRunning', 'DistanceCycling', 'DistanceSwimming'].filter((s) => doc.streams[s]).length;
  return (doc.rawComplete ? 1e12 : 0) + useful * 1e9 + Object.values(doc.streams).reduce((n, s) => n + s.points, 0);
}

/** Groups of two or more workouts that are confidently the same session (greedy by start, every member must match). */
export function sessionGroups(list: SessionWorkout[]): SessionWorkout[][] {
  const sorted = [...list].sort((a, b) => a.s - b.s || a.id.localeCompare(b.id));
  const used = new Set<string>();
  const groups: SessionWorkout[][] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    if (used.has(a.id)) continue;
    const group = [a];
    for (let j = i + 1; j < sorted.length && sorted[j]!.s - a.s <= SESSION_MATCH.startMs; j++) {
      const b = sorted[j]!;
      if (!used.has(b.id) && group.every((g) => sameSession(g, b))) group.push(b);
    }
    if (group.length > 1) {
      group.forEach((g) => used.add(g.id));
      groups.push(group);
    }
  }
  return groups;
}

/**
 * Resolves workouts into sessions. `richness` scores the copies of a group (see rawRichness); the richest is the primary,
 * then the one with a distance, then the longer one. Ties fall back to the id so results are stable.
 */
export function resolveSessions(list: SessionWorkout[], richness: ReadonlyMap<string, number> = new Map()): Resolution {
  const copyOf = new Map<string, string>();
  const sessions: Session[] = [];
  const grouped = new Set<string>();
  for (const group of sessionGroups(list)) {
    const ranked = [...group].sort((a, b) =>
      (richness.get(b.id) ?? 0) - (richness.get(a.id) ?? 0)
      || Number(b.distM !== null) - Number(a.distM !== null)
      || durOf(b) - durOf(a)
      || a.id.localeCompare(b.id));
    const [primary, ...others] = ranked as [SessionWorkout, ...SessionWorkout[]];
    for (const o of others) copyOf.set(o.id, primary.id);
    group.forEach((g) => grouped.add(g.id));
    sessions.push({ primary, others });
  }
  for (const w of list) if (!grouped.has(w.id)) sessions.push({ primary: w, others: [] });
  sessions.sort((a, b) => a.primary.s - b.primary.s || a.primary.id.localeCompare(b.primary.id));

  const possible = new Map<string, string[]>();
  const add = (a: string, b: string) => possible.set(a, [...(possible.get(a) ?? []), b]);
  for (let i = 0; i < sessions.length; i++) {
    const a = sessions[i]!.primary;
    for (let j = i + 1; j < sessions.length && sessions[j]!.primary.s < a.e; j++) {
      const b = sessions[j]!.primary;
      if (overlapsMostly(a, b)) {
        add(a.id, b.id);
        add(b.id, a.id);
      }
    }
  }
  return { sessions, copyOf, possible };
}

/** Ids of every workout in a group of two or more: only these need their raw-data index read to pick a primary. */
export const idsNeedingRichness = (list: SessionWorkout[]): string[] => sessionGroups(list).flat().map((w) => w.id);

/** Resolves with richness read from the raw-data index of grouped workouts only. */
export async function resolveWithRaw(list: SessionWorkout[], getDoc: (id: string) => Promise<WorkoutDataDoc | null>): Promise<Resolution & { docs: Map<string, WorkoutDataDoc | null> }> {
  const ids = idsNeedingRichness(list);
  const docs = new Map(await Promise.all(ids.map(async (id) => [id, await getDoc(id)] as const)));
  const richness = new Map(ids.map((id) => [id, rawRichness(docs.get(id) ?? null)]));
  return { ...resolveSessions(list, richness), docs };
}

/** "Garmin" for workouts the Garmin Connect app wrote into Apple Health (with the device when it is named). */
export function sourceLabel(w: Pick<SessionWorkout, 'src' | 'bid' | 'dev'>): string | null {
  if (w.bid && /^com\.garmin\./i.test(w.bid)) {
    // The device field can name the phone that wrote the copy rather than the watch: only a non-Apple name is the device.
    const dev = w.dev && w.dev.trim() && !/iphone|ipad|apple|watch/i.test(w.dev) ? w.dev.trim() : null;
    return dev ? (/^garmin\b/i.test(dev) ? dev : `Garmin ${dev}`) : 'Garmin';
  }
  return w.src;
}

export const recordingRef = (w: SessionWorkout) => ({ id: w.id, source: sourceLabel(w), device: w.dev });

export const SESSION_NOTE = 'Workouts recorded by two devices or apps (for example an Apple Watch and a Garmin) are shown and counted once; the other recordings are listed under also_recorded_by and can still be opened by id. possible_duplicate_of marks overlapping workouts of the same sport that did not match closely enough to merge: both are shown and counted, so mention it if totals look high.';
