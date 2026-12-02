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
