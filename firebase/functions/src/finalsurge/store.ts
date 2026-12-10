/**
 * Where Final Surge data lives, all under users/{uid} so account deletion (recursiveDelete in purgeUserData) removes it:
 *   users/{uid}/integrations/finalsurge   the encrypted login and sync state (FinalSurgeConnection)
 *   users/{uid}/plannedWorkouts/{key}     one planned workout as Final Surge sent it (PlannedWorkoutDoc)
 * The phone cannot read either (firestore.rules); only Cloud Functions do.
 *
 * Every write that comes from a sync is guarded: it is dropped when the account is being deleted, its generation
 * changed, or the connection was removed or replaced (connVersion) while the sync was running.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { FinalSurgeErrorCode } from './client.js';
import type { UserDoc } from '../store/types.js';
import { deleteProviderPlans, type PlanProvider } from '../plans/source.js';

export type ConnectionStatus = 'syncing' | 'ok' | 'reconnect' | 'error';
export type SyncErrorCode = FinalSurgeErrorCode | 'crypto' | 'internal';

export interface FinalSurgeConnection {
  provider: 'finalsurge';
  connVersion: number;
  /** KMS ciphertext of {"email","password"}. */
  login: string;
  /** KMS ciphertext of {"token","userKey"}, reused until Final Surge rejects it. */
  session: string | null;
  status: ConnectionStatus;
  errorCode: SyncErrorCode | null;
  /** Whether the user lets the AI assistants read the plan (separate opt-in, default off). */
  shareWithAI: boolean;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  /** The first, long import (12 months back) finished. */
  initialDone: boolean;
  /** No sync before this time (Final Surge's Retry-After, or backoff after failures). */
  notBefore: number;
  /** Consecutive failed syncs. */
  failures: number;
  /** A running sync holds this lease so overlapping runs skip. */
  leaseUntil: number;
  /** Planned workouts stored. */
  planned: number;
  /** A sample plan on KROK's review account (scripts/synthetic/reviewer-plan.mjs): no login, never synced. */
  sample?: boolean;
}

export interface PlannedWorkoutDoc {
  key: string;
  /** Which service wrote it. Missing: Final Surge (documents written before other services existed). */
  provider?: PlanProvider;
  /** Calendar day the coach planned it for, YYYY-MM-DD (no timezone conversion). */
  date: string;
  /** Hash of the list row; a change means the coach edited the workout. */
  listHash: string;
  /** Raw list row and structured steps as JSON text (Final Surge's own shape; kept whole so nothing is lost). */
  rowJson: string;
  stepsJson: string | null;
  /** First time KROK saw this workout: plans first seen after the day they were for are labelled as such. */
  firstSeenAt: number;
  updatedAt: number;
  /** Earlier versions after coach edits, newest first (at most MAX_HISTORY). */
  history: { changedAt: number; date: string; rowJson: string; stepsJson: string | null }[];
  /** Intervals.icu: when a complete listing of its window no longer had it (hidden from the plan, kept as history). */
  removedAt?: number | null;
  /** Intervals.icu: the version last seen before the plan's day began anywhere (UTC+14), for fair comparisons. */
  preDay?: { seenAt: number; rowJson: string; planHash: string } | null;
  /** Intervals.icu: hash of what the coach prescribed (not Intervals.icu's resolved targets or estimates). */
  planHash?: string;
}

export const MAX_HISTORY = 3;

export interface SyncGuard { uid: string; generation: number; connVersion: number }

export interface PlanStore {
  getConnection(uid: string): Promise<FinalSurgeConnection | null>;
  /** Creates or replaces the connection (connVersion + 1) and removes plans of an earlier connection. Null when the account is missing or being deleted. */
  connect(uid: string, init: { login: string; session: string | null; shareWithAI: boolean }, now: number): Promise<{ guard: SyncGuard } | null>;
  /** Removes the connection and every stored plan. */
  disconnect(uid: string): Promise<void>;
  setShare(uid: string, on: boolean): Promise<boolean>;
  /** Takes the sync lease when free. Null when another run holds it, or the connection changed. */
  lease(uid: string, now: number, ms: number): Promise<{ guard: SyncGuard; conn: FinalSurgeConnection } | null>;
  /** Guarded update of sync state. False when the connection or account changed. */
  update(g: SyncGuard, patch: Partial<FinalSurgeConnection>): Promise<boolean>;
  listPlanned(uid: string, start?: string, end?: string): Promise<PlannedWorkoutDoc[]>;
  /** Guarded writes. False (and nothing written) when the connection or account changed. */
  writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[], deletes: string[]): Promise<boolean>;
  /** Users with a Final Surge connection that may be synced now. */
  dueConnections(now: number, limit: number): Promise<string[]>;
}

const CHUNK = 200;

export class FirestorePlanStore implements PlanStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('finalsurge'); }
  private plans(uid: string) { return this.userRef(uid).collection('plannedWorkouts'); }

  async getConnection(uid: string) {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as FinalSurgeConnection) : null;
  }

  /** Final Surge's plans only: other services' plans stay. */
  private async deleteAllPlans(uid: string) {
    await deleteProviderPlans(this.db, uid, 'finalsurge');
  }

  async connect(uid: string, init: { login: string; session: string | null; shareWithAI: boolean }, now: number) {
    const result = await this.db.runTransaction(async (tx) => {
      const [user, old] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      if (!user.exists || (user.data() as UserDoc).deleting) return null;
      const connVersion = ((old.data() as FinalSurgeConnection | undefined)?.connVersion ?? 0) + 1;
      const conn: FinalSurgeConnection = {
        provider: 'finalsurge', connVersion, login: init.login, session: init.session, status: 'syncing', errorCode: null, shareWithAI: init.shareWithAI,
        connectedAt: now, lastSyncAt: null, lastAttemptAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0, planned: 0,
      };
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: (user.data() as UserDoc).generation, connVersion } };
    });
    // Final Surge plans from an earlier connection (maybe another Final Surge account) go; the new sync writes fresh ones.
    if (result) await this.deleteAllPlans(uid);
    return result;
  }

  async disconnect(uid: string) {
    await this.connRef(uid).delete();
    await this.deleteAllPlans(uid);
  }

  async setShare(uid: string, on: boolean) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return false;
      tx.update(this.connRef(uid), { shareWithAI: on });
      return true;
    });
  }

  private async check(tx: FirebaseFirestore.Transaction, g: SyncGuard): Promise<FinalSurgeConnection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined, c = conn.data() as FinalSurgeConnection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connVersion !== g.connVersion) return null;
    return c;
  }

  async lease(uid: string, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, conn] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined, c = conn.data() as FinalSurgeConnection | undefined;
      if (!u || u.deleting || !c || c.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: { ...c, leaseUntil: now + ms } };
    });
  }

  async update(g: SyncGuard, patch: Partial<FinalSurgeConnection>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async listPlanned(uid: string, start?: string, end?: string) {
    let q: FirebaseFirestore.Query = this.plans(uid);
    if (start) q = q.where('date', '>=', start);
    if (end) q = q.where('date', '<=', end);
    const snap = await q.get();
    return snap.docs.map((d) => d.data() as PlannedWorkoutDoc);
  }

  async writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[], deletes: string[]) {
    const ops = [...upserts.map((u) => ({ u })), ...deletes.map((d) => ({ d }))];
    for (let i = 0; i < ops.length || i === 0; i += CHUNK) {
      const chunk = ops.slice(i, i + CHUNK);
      const ok = await this.db.runTransaction(async (tx) => {
        if (!(await this.check(tx, g))) return false;
        for (const op of chunk) {
          if ('u' in op) tx.set(this.plans(g.uid).doc(op.u.key), op.u);
          else tx.delete(this.plans(g.uid).doc(op.d));
        }
        return true;
      });
      if (!ok) return false;
      if (!ops.length) break;
    }
    return true;
  }

  async dueConnections(now: number, limit: number) {
    const snap = await this.db.collectionGroup('integrations').where('provider', '==', 'finalsurge').where('notBefore', '<=', now).limit(limit).get();
    const out: string[] = [];
    for (const d of snap.docs) {
      const c = d.data() as FinalSurgeConnection;
      const uid = d.ref.parent.parent?.id;
      if (uid && c.status !== 'reconnect' && c.leaseUntil <= now) out.push(uid);
    }
    return out;
  }
}
