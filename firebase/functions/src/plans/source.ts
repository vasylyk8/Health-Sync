/**
 * Training-plan services behind the plan tools. Every planned workout lives in users/{uid}/plannedWorkouts; a document
 * without `provider` was written by Final Surge before other services existed (no migration: such documents are read as
 * Final Surge everywhere). A document naming any other value is not read at all, so a malformed record can never be
 * shown as, or deleted as, another service's plan.
 */
import type { Firestore } from 'firebase-admin/firestore';

export type PlanProvider = 'finalsurge' | 'intervals';

export const SOURCE_LABEL: Record<PlanProvider, string> = { finalsurge: 'Final Surge', intervals: 'Intervals.icu' };

export function providerOf(d: { provider?: unknown }): PlanProvider | null {
  if (d.provider === undefined || d.provider === null || d.provider === 'finalsurge') return 'finalsurge';
  if (d.provider === 'intervals') return 'intervals';
  return null;
}

/** Deletes one service's planned workouts, leaving every other service's untouched. */
export async function deleteProviderPlans(db: Firestore, uid: string, provider: PlanProvider): Promise<number> {
  const col = db.collection('users').doc(uid).collection('plannedWorkouts');
  const snap = await col.select('provider').get();
  const mine = snap.docs.filter((d) => providerOf(d.data()) === provider);
  for (let i = 0; i < mine.length; i += 400) {
    const batch = db.batch();
    mine.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  return mine.length;
}
