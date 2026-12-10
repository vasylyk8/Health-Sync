import type { Firestore } from 'firebase-admin/firestore';
import { isInternal } from '../analytics/rollup.js';
import { TOPICS } from '../analytics/topics.js';
import { log } from '../log.js';
import { round } from '../query/calc.js';
import { ToolError, type QueryDeps } from '../query/context.js';
import { withDuck } from '../query/duck.js';
import { dailyMaps, enabledCategories, loadProfile } from '../query/health.js';
import type { WorkoutRow } from '../query/lookup.js';
import { loadWorkoutSummaries } from '../query/workouts.js';
import type { BlobStore, MetaStore, UserDoc } from '../store/types.js';

/**
 * Insights profiles for people who said yes to "Help us build a better KROK" (docs/legal/INSIGHTS_CHANGES.md).
 * Built daily from data the server already holds and written to users/{uid}/insights/profile, overwritten each run.
 * A missing value stays missing (null), never zero. Never included: cycle data, routes or streams, nutrition entries.
 */

const DAY_MS = 86_400_000;
export const PROFILE_WEEKS = 12;
export const HISTORY_WEEKS = 52;

export interface UsageFacts {
  signedUpAt: number | null;
  lastActiveAt: number | null;
  assistants: string[];
  appVersion: string | null;
  region: string | null;
  osMajor: number | null;
  /** Assistant questions (successful KROK tool calls) per week, oldest first, last PROFILE_WEEKS weeks. */
  questionsPerWeek: { week: string; count: number }[];
  topics: Partial<Record<(typeof TOPICS)[number], number>>;
  appOpens28d: number;
}

interface Weekly { week: string; value: number | null; days: number }

/** Monday (UTC date string) of the week holding `day`. */
export const weekOf = (day: string) => {
  const t = Date.parse(day + 'T00:00:00Z');
  const dow = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - dow * DAY_MS).toISOString().slice(0, 10);
};
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
const localDay = (ms: number, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Mondays of the last `n` weeks ending with the week of `today`, oldest first. */
const weeksBack = (today: string, n: number) => {
  const last = weekOf(today);
  return Array.from({ length: n }, (_, i) => addDays(last, (i - n + 1) * 7));
};

/** Weekly mean of a daily metric over the given weeks; a week without readings is null. */
function weeklyMean(byDay: Map<string, Record<string, unknown>>, key: string, weeks: string[], scale = 1, digits = 1): Weekly[] {
  const sums = new Map<string, number[]>();
  for (const [day, m] of byDay) {
    const v = num(m[key]);
    if (v === null) continue;
    const w = weekOf(day);
    (sums.get(w) ?? sums.set(w, []).get(w)!).push(v);
  }
  return weeks.map((week) => {
    const xs = sums.get(week) ?? [];
    const m = mean(xs);
    return { week, value: m === null ? null : round(m * scale, digits), days: xs.length };
  });
}

/** Latest reading of a daily metric and its date. */
function latest(byDay: Map<string, Record<string, unknown>>, key: string, scale = 1, digits = 1) {
  let best: { date: string; value: number } | null = null;
  for (const [day, m] of byDay) {
    const v = num(m[key]);
    if (v !== null && (!best || day > best.date)) best = { date: day, value: round(v * scale, digits)! };
  }
  return best;
}

/** Mean of a daily metric over the `days` days ending `today`, with the number of days that had a reading. */
function recentMean(byDay: Map<string, Record<string, unknown>>, key: string, today: string, days: number, scale = 1, digits = 1) {
  const from = addDays(today, -days + 1);
  const xs: number[] = [];
  for (const [day, m] of byDay) {
    const v = num(m[key]);
    if (v !== null && day >= from && day <= today) xs.push(v);
  }
  const m = mean(xs);
  return { value: m === null ? null : round(m * scale, digits), daysWithData: xs.length, ofDays: days };
}

const isWatch = (w: WorkoutRow) => /watch/i.test(w.dev ?? '');
const durSec = (w: WorkoutRow) => num(w.extra.dur) ?? (w.e - w.s) / 1000;
const sportOf = (w: WorkoutRow) => (typeof w.extra.actName === 'string' ? w.extra.actName : 'Unknown');

/**
 * The same session recorded twice (a watch and a phone app) is counted once: two workouts of the same sport that
 * overlap by at least half of the shorter one. The Watch recording wins; otherwise the longer one.
 */
export function dedupeWorkouts(ws: WorkoutRow[]): WorkoutRow[] {
  const sorted = [...ws].sort((a, b) => a.s - b.s);
  const drop = new Set<string>();
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    if (drop.has(a.id)) continue;
    for (let j = i + 1; j < sorted.length && sorted[j]!.s < a.e; j++) {
      const b = sorted[j]!;
      if (drop.has(b.id) || sportOf(a) !== sportOf(b)) continue;
      const overlap = Math.min(a.e, b.e) - Math.max(a.s, b.s);
      if (overlap < 0.5 * Math.min(a.e - a.s, b.e - b.s)) continue;
      const keepA = isWatch(a) !== isWatch(b) ? isWatch(a) : durSec(a) >= durSec(b);
      drop.add(keepA ? b.id : a.id);
      if (!keepA) break;
    }
  }
  return sorted.filter((w) => !drop.has(w.id));
}

/** Source app of a workout without personal names: Apple's own sources are named by device type, not the device's name. */
const appOf = (w: WorkoutRow) => {
  if (!w.bid) return 'Unknown';
  if (w.bid.startsWith('com.apple.')) return isWatch(w) ? 'Apple Watch (Workout app)' : 'Apple (iPhone)';
  return w.src && w.src.length <= 60 ? w.src : w.bid;
};

const countBy = (xs: string[]) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
};

/** Builds one person's profile from their stored data. Reads nothing beyond the categories they switched on. */
export async function computeInsightsProfile(q: QueryDeps, label: string, usage: UsageFacts) {
  const now = q.now();
  const today = localDay(now, q.tz);
  const weeks = weeksBack(today, PROFILE_WEEKS);
  const yearWeeks = weeksBack(today, HISTORY_WEEKS);
  const from = yearWeeks[0]!;
  const cats = await enabledCategories(q);

  let about: { age: number | null; sex: string | null } = { age: null, sex: null };
  if (cats.has('profile')) {
    try {
      const { profile } = await loadProfile(q, now);
      about = { age: profile.age_years ?? null, sex: typeof profile.sex === 'string' ? profile.sex : null };
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
    }
  }

  return withDuck(async (c, dir) => {
    // Core daily metrics only: never cycle or nutrition, whatever else the person switched on.
    const { byDay } = await dailyMaps(c, dir, q, new Set(['core']), Date.parse(from + 'T00:00:00Z') - DAY_MS, now + DAY_MS, from, today);
    const loaded = await loadWorkoutSummaries(c, dir, q, q.tz, from, today);
    const workouts = dedupeWorkouts(loaded.workouts);

    const weekly = new Map<string, Map<string, { sessions: number; km: number; hours: number; kmKnown: boolean }>>();
    const yearly = new Map<string, { sessions: number; km: number; hours: number }>();
    const runWeeks = new Map<string, { m: number; sec: number; hrSec: number; hrWeight: number }>();
    for (const w of workouts) {
      const sport = sportOf(w);
      const day = w.startLocal.slice(0, 10);
      const week = weekOf(day);
      const dist = num(w.extra.dist);
      const sec = durSec(w);
      const y = yearly.get(sport) ?? { sessions: 0, km: 0, hours: 0 };
      y.sessions++; y.km += (dist ?? 0) / 1000; y.hours += sec / 3600;
      yearly.set(sport, y);
      if (week >= weeks[0]!) {
        const bySport = weekly.get(week) ?? new Map();
        const s = bySport.get(sport) ?? { sessions: 0, km: 0, hours: 0, kmKnown: false };
        s.sessions++; s.hours += sec / 3600;
        if (dist !== null) { s.km += dist / 1000; s.kmKnown = true; }
        bySport.set(sport, s);
        weekly.set(week, bySport);
        if (/running/i.test(sport) && dist !== null && dist > 0) {
          const r = runWeeks.get(week) ?? { m: 0, sec: 0, hrSec: 0, hrWeight: 0 };
          r.m += dist; r.sec += sec;
          const hr = num(w.extra.hrAvg);
          if (hr !== null) { r.hrSec += hr * sec; r.hrWeight += sec; }
          runWeeks.set(week, r);
        }
      }
    }

    const height = latest(byDay, 'heightM', 100, 0);
    return {
      label,
      builtAt: now,
      asOf: today,
      timezone: q.tz,
      about: { ...about, heightCm: height?.value ?? null },
      body: {
        weightKg: latest(byDay, 'bodyMassKg'),
        bodyFatPct: latest(byDay, 'bodyFatPct'),
        weightWeeklyKg: weeklyMean(byDay, 'bodyMassKg', yearWeeks).filter((w) => w.value !== null),
      },
      training: {
        weeks: weeks.map((week) => ({
          week,
          sports: [...(weekly.get(week)?.entries() ?? [])].map(([sport, s]) => ({ sport, sessions: s.sessions, km: s.kmKnown ? round(s.km, 1) : null, hours: round(s.hours, 1) })),
        })),
        last52Weeks: [...yearly.entries()].sort((a, b) => b[1].sessions - a[1].sessions)
          .map(([sport, s]) => ({ sport, sessions: s.sessions, km: round(s.km, 1), hours: round(s.hours, 1) })),
        runningWeekly: weeks.map((week) => {
          const r = runWeeks.get(week);
          return { week, km: r ? round(r.m / 1000, 1) : null, paceMinPerKm: r ? round(r.sec / 60 / (r.m / 1000), 2) : null, avgHr: r && r.hrWeight ? round(r.hrSec / r.hrWeight, 0) : null };
        }),
        workoutsCounted: workouts.length,
        duplicatesRemoved: loaded.workouts.length - workouts.length,
      },
      health: {
        sleepHours: { last28d: recentMean(byDay, 'sleepAsleepMin', today, 28, 1 / 60), weekly: weeklyMean(byDay, 'sleepAsleepMin', weeks, 1 / 60) },
        restingHr: { latest: latest(byDay, 'restingHr', 1, 0), last28d: recentMean(byDay, 'restingHr', today, 28, 1, 0), weekly: weeklyMean(byDay, 'restingHr', weeks, 1, 0) },
        hrvMs: { latest: latest(byDay, 'hrv', 1, 0), last28d: recentMean(byDay, 'hrv', today, 28, 1, 0), weekly: weeklyMean(byDay, 'hrv', weeks, 1, 0) },
        vo2max: { latest: latest(byDay, 'vo2max'), weekly: weeklyMean(byDay, 'vo2max', yearWeeks).filter((w) => w.value !== null) },
        steps: { last28d: recentMean(byDay, 'steps', today, 28, 1, 0), weekly: weeklyMean(byDay, 'steps', weeks, 1, 0) },
      },
      sources: { apps: countBy(workouts.map(appOf)), devices: countBy(workouts.map((w) => w.dev ?? 'Unknown')) },
      usage,
      coverage: { from, to: today, daysWithDailyData: [...byDay.keys()].filter((d) => d >= from && d <= today).length },
      notes: ['A null value means nothing was recorded, not zero.', 'Sources come from workouts only.'],
    };
  });
}

export type InsightsProfile = Awaited<ReturnType<typeof computeInsightsProfile>>;

/** Usage facts from the access log (last 90 days by its TTL) and product events. Topics, never arguments. */
export async function loadUsageFacts(db: Firestore, uid: string, user: UserDoc, now: number, tz: string): Promise<UsageFacts> {
  const weeks = weeksBack(localDay(now, tz), PROFILE_WEEKS);
  const [access, events] = await Promise.all([
    db.collection('accessLog').where('uid', '==', uid).select('at', 'ok', 'topic').get(),
    db.collection('productEvents').where('uid', '==', uid).select('name', 'at').get(),
  ]);
  const perWeek = new Map<string, number>();
  const topics: UsageFacts['topics'] = {};
  let lastActive = 0;
  for (const d of access.docs) {
    const at = num(d.get('at'));
    if (at === null || d.get('ok') !== true) continue;
    lastActive = Math.max(lastActive, at);
    const w = weekOf(localDay(at, tz));
    perWeek.set(w, (perWeek.get(w) ?? 0) + 1);
    const t = d.get('topic');
    if (typeof t === 'string' && (TOPICS as readonly string[]).includes(t)) topics[t as keyof UsageFacts['topics']] = (topics[t as keyof UsageFacts['topics']] ?? 0) + 1;
  }
  const appOpens28d = events.docs.filter((d) => d.get('name') === 'app_opened' && (num(d.get('at')) ?? 0) >= now - 28 * DAY_MS).length;
  const a = user.analytics;
  return {
    signedUpAt: user.createdAt ?? null,
    lastActiveAt: Math.max(lastActive, user.lastVisibleAt ?? 0) || null,
    assistants: Object.keys(user.connections ?? {}).sort(),
    appVersion: a?.appVersion ?? null,
    region: a?.device?.region ?? null,
    osMajor: a?.device?.osMajor ?? null,
    questionsPerWeek: weeks.map((week) => ({ week, count: perWeek.get(week) ?? 0 })),
    topics,
    appOpens28d,
  };
}

export interface ProfileJobDeps { db: Firestore; meta: MetaStore; data: BlobStore }
type Build = typeof computeInsightsProfile;
type Outcome = 'written' | 'skipped' | 'failed';

/**
 * Builds and writes one person's profile. Skips internal accounts, accounts being deleted and anyone without a yes, and
 * re-checks consent in a transaction before the write so a "turn off" meanwhile is never undone. Overwrites the
 * previous profile, so running it twice is harmless. Never throws: a failure is logged (no health values) and reported.
 */
async function buildOne(d: ProfileJobDeps, uid: string, user: UserDoc | undefined, now: number, build: Build): Promise<Outcome> {
  const label = user?.insights?.label;
  if (!user || user.insights?.on !== true || !label || user.deleting || isInternal({ uid, analytics: user.analytics })) return 'skipped';
  try {
    const tz = user.tz ?? 'UTC';
    const usage = await loadUsageFacts(d.db, uid, user, now, tz);
    const profile = await build({ uid, meta: d.meta, data: d.data, now: () => now, tz }, label, usage);
    const ref = d.db.collection('users').doc(uid);
    const ok = await d.db.runTransaction(async (tx) => {
      const fresh = await tx.get(ref);
      const f = fresh.data() as UserDoc | undefined;
      if (!f || f.deleting || f.insights?.on !== true || f.insights.label !== label) return false;
      tx.set(ref.collection('insights').doc('profile'), profile);
      return true;
    });
    return ok ? 'written' : 'skipped';
  } catch (err) {
    log.error('insights profile failed', { uid, code: (err as { code?: string }).code ?? 'internal' });
    return 'failed';
  }
}

/**
 * Daily job: rebuilds the profile of every consenting person. Skips internal accounts and accounts being deleted, and
 * re-checks consent in a transaction before every write so a "turn off" during the run is never undone.
 */
export async function buildInsightsProfiles(d: ProfileJobDeps, now: number = Date.now(), build: Build = computeInsightsProfile) {
  const snap = await d.db.collection('users').where('insights.on', '==', true).get();
  let written = 0, skipped = 0, failed = 0;
  for (const doc of snap.docs) {
    const r = await buildOne(d, doc.id, doc.data() as UserDoc, now, build);
    if (r === 'written') written++; else if (r === 'skipped') skipped++; else failed++;
  }
  log.info('insights profiles built', { count: written, op: `skipped=${skipped} failed=${failed}` });
  return { written, skipped, failed };
}

/**
 * One person's profile, built right after they say yes (queued by setInsightsConsent) so the owner's report does not
 * wait for the daily job. Same rules and checks as the daily job; if it fails, the daily job builds it.
 */
export async function buildInsightsProfileFor(d: ProfileJobDeps, uid: string, now: number = Date.now(), build: Build = computeInsightsProfile): Promise<Outcome> {
  let user: UserDoc | undefined;
  try {
    user = (await d.db.collection('users').doc(uid).get()).data() as UserDoc | undefined;
  } catch (err) {
    log.error('insights profile failed', { uid, code: (err as { code?: string }).code ?? 'internal' });
    return 'failed';
  }
  const r = await buildOne(d, uid, user, now, build);
  log.info('insights profile built on consent', { uid, result: r });
  return r;
}
