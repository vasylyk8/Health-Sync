import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { UserDoc } from '../store/types.js';
import type { ProductEvent } from './contract.js';
import { ANALYTICS_DAY, ROLLUP_WINDOW_DAYS, analyticsDateKey, analyticsDayStart, computeRollups, isInternal, loadBatches, numericContribution, personSince,
  type AccessRow, type AnalyticsUser, type DaySet } from './rollup.js';

/**
 * What one account adds to each recent day's numbers, without its identity. Deleting an account removes its
 * milestones, events and logs; adding this to `analyticsAdjustments/{date}` first keeps the recent history from
 * shifting (days older than the rollup window are final and already include it).
 */
export type Contribution = Record<string, Record<string, unknown>>;

export async function analyticsContribution(db: Firestore, uid: string, now = Date.now()): Promise<Contribution | null> {
  const userSnap = await db.collection('users').doc(uid).get();
  if (!userSnap.exists) return null;
  const doc = userSnap.data() as UserDoc;
  const user: AnalyticsUser = { uid, analytics: doc.analytics, deleting: doc.deleting, createdAt: doc.createdAt, lastVisibleAt: doc.lastVisibleAt };
  if (doc.deleting || doc.analytics?.archivedAt !== undefined || isInternal(user)) return null;
  const start = analyticsDayStart(now) - (ROLLUP_WINDOW_DAYS - 1) * ANALYTICS_DAY;
  // Queried by uid only (no composite index needed); one account's 90 days of rows are few.
  const [accessSnap, eventSnap, batches, setSnap] = await Promise.all([
    db.collection('accessLog').where('uid', '==', uid).get(),
    db.collection('productEvents').where('uid', '==', uid).get(),
    loadBatches(db, start, uid).catch(() => []),
    db.collection('analyticsDaySets').where('date', '>=', analyticsDateKey(start - 27 * ANALYTICS_DAY)).where('date', '<', analyticsDateKey(start)).get(),
  ]);
  const access = accessSnap.docs.map((d) => d.data() as AccessRow).filter((r) => r.at >= start);
  const events = eventSnap.docs.map((d) => d.data() as ProductEvent).filter((e) => e.at >= start);
  const keep = (ids: string[] | undefined) => (ids ?? []).filter((id) => id === uid);
  const priorDaySets = setSnap.docs.map((d) => d.data() as DaySet).map((s) => ({ date: s.date, active: keep(s.active), syncing: keep(s.syncing),
    activeByProvider: Object.fromEntries(Object.entries(s.activeByProvider ?? {}).map(([p, ids]) => [p, keep(ids)])) }));
  const { rollups } = computeRollups({ users: [user], access, events, batches, priorDaySets }, start, now, now);
  const out: Contribution = {};
  for (const row of rollups) {
    const c = numericContribution(row) as Record<string, unknown> | undefined;
    if (c) out[row.date] = c;
  }
  if (personSince(user) !== null) {
    const today = analyticsDateKey(now);
    const day = (out[today] ??= {}) as { people?: Record<string, unknown> };
    day.people = { ...(day.people ?? {}), deleted: 1 };
  }
  return out;
}

function increments(value: unknown): unknown {
  if (typeof value === 'number') return FieldValue.increment(value);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, increments(v)]));
  return value;
}

/**
 * Inside the deletion transaction (after its reads): adds the contribution. Returns the user-document fields that
 * mark the account as archived, for the caller's single update of that document.
 */
export function writeContribution(db: Firestore, tx: Transaction, contribution: Contribution, now: number): Record<string, unknown> {
  for (const [date, numbers] of Object.entries(contribution)) {
    tx.set(db.collection('analyticsAdjustments').doc(date), { date, ...(increments(numbers) as object) }, { merge: true });
  }
  return { 'analytics.archivedAt': now };
}

/**
 * A reinstall that switched to an existing account. Its throwaway install account is deleted by the app right away
 * (onboarding restore), before anyone knows which account it switched to. Its share is held here, keyed by the
 * throwaway id, until the restored account reports itself (`restore_completed`): it is dropped when that account is
 * internal (the operator's own reinstall) and added otherwise. Unclaimed holds are added after a day (older apps).
 */
export const PENDING_RESTORE_MS = 86_400_000;
const PENDING = 'analyticsPendingRestores';

/** A throwaway install account that restored an existing account in the last day and is not a person. */
export const isRecentRestore = (a: UserDoc['analytics'] | undefined, now: number) =>
  a?.restoredAt !== undefined && now - a.restoredAt < PENDING_RESTORE_MS && personSince({ analytics: a }) === null;

/** Inside the deletion transaction: holds the throwaway install's share instead of adding it. */
export function holdContribution(db: Firestore, tx: Transaction, uid: string, contribution: Contribution, now: number): Record<string, unknown> {
  tx.set(db.collection(PENDING).doc(uid), { contribution, at: now, expireAt: new Date(now + 7 * ANALYTICS_DAY) });
  return { 'analytics.archivedAt': now };
}

const FIREBASE_UID_RE = /^[A-Za-z0-9]{20,40}$/;

/**
 * The restored account `uid` says which throwaway install it came from. When `uid` is internal, that install is
 * internal too (left out of every number); otherwise a held share is added. Never links the two ids anywhere.
 */
export async function resolveRestoredInstall(db: Firestore, uid: string, previous: unknown, now = Date.now()): Promise<{ recorded: boolean }> {
  if (typeof previous !== 'string' || !FIREBASE_UID_RE.test(previous) || previous === uid) return { recorded: false };
  const callerRef = db.collection('users').doc(uid), prevRef = db.collection('users').doc(previous), holdRef = db.collection(PENDING).doc(previous);
  return db.runTransaction(async (tx) => {
    const [caller, prev, hold] = await Promise.all([tx.get(callerRef), tx.get(prevRef), tx.get(holdRef)]);
    if (!caller.exists) return { recorded: false };
    const internal = isInternal({ uid, analytics: (caller.data() as UserDoc).analytics });
    let recorded = false;
    // The install that is still there (restore from the first screen): it inherits the internal mark.
    const prevAnalytics = prev.exists ? (prev.data() as UserDoc).analytics : undefined;
    if (prev.exists && !(prev.data() as UserDoc).deleting && isRecentRestore(prevAnalytics, now) && internal && prevAnalytics?.internal !== true) {
      tx.update(prevRef, { 'analytics.internal': true });
      recorded = true;
    }
    // The install that was deleted (restore during onboarding): its held share is dropped or added.
    if (hold.exists) {
      if (!internal) writeContribution(db, tx, hold.get('contribution') as Contribution, now);
      tx.delete(holdRef);
      recorded = true;
    }
    return { recorded };
  });
}

/** Adds the held shares nobody claimed within a day (installs of app versions that do not report the restore). */
export async function releasePendingRestores(db: Firestore, now = Date.now()): Promise<number> {
  const snap = await db.collection(PENDING).where('at', '<', now - PENDING_RESTORE_MS).limit(200).get();
  for (const doc of snap.docs) {
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (!fresh.exists) return;
      writeContribution(db, tx, fresh.get('contribution') as Contribution, now);
      tx.delete(doc.ref);
    });
  }
  return snap.size;
}
