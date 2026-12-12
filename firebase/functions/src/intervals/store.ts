/**
 * Where Intervals.icu data lives (docs/INTERVALS.md):
 *   users/{uid}/integrations/intervals    the encrypted access token and sync state (IntervalsConnection)
 *   users/{uid}/plannedWorkouts/icu-...   one planned workout or race as Intervals.icu sent it (provider "intervals")
 *   intervalsAttempts/{sha256(state)}     one sign-in in progress (10 minutes, single use)
 * Clients can read none of these (firestore.rules); only Cloud Functions do. Account deletion removes users/{uid}.
 *
 * Every sync write is guarded: dropped when the account is being deleted, its generation changed, or the connection
 * was replaced or is being disconnected (connVersion) while the sync was running.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { PlannedWorkoutDoc, SyncGuard } from '../finalsurge/store.js';
import type { UserDoc } from '../store/types.js';
import { deleteProviderPlans, providerOf } from '../plans/source.js';
import type { IntervalsErrorCode } from './client.js';

export type IntervalsStatus = 'syncing' | 'ok' | 'reconnect' | 'error' | 'disconnecting';
export type IntervalsSyncError = IntervalsErrorCode | 'crypto' | 'internal';

export interface IntervalsConnection {
  provider: 'intervals';
  connVersion: number;
  /** KMS ciphertext of the access token (bound to the uid). Null on the review account's sample. */
  token: string | null;
  athleteId: string;
  scope: string[];
  status: IntervalsStatus;
  errorCode: IntervalsSyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  planned: number;
  /** Calendar days the last complete runs read (YYYY-MM-DD): readFrom from the first import, readTo from the latest run. */
  readFrom: string | null;
  readTo: string | null;
  /** Revoking at Intervals.icu after a disconnect: attempts so far. */
  revokeAttempts?: number;
  sample?: boolean;
}

export type AttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';
export interface ConnectAttempt {
  uid: string;
  /** PKCE verifier: useless without the one-time code and KROK's client secret; deleted with the attempt. */
  verifier: string;
  createdAt: number;
  expiresAt: number;
  status: AttemptStatus;
  /** Fixed words for the app ("denied", "wrong_scope", "try_again"...), never provider text. */
  error: string | null;
}

export const ATTEMPT_MS = 10 * 60_000;

export interface IntervalsStore {
  getConnection(uid: string): Promise<IntervalsConnection | null>;
  createAttempt(stateHash: string, a: ConnectAttempt): Promise<void>;
  /** Marks a pending, unexpired attempt as used and returns it; null for unknown, used or expired ones (replays). */
  takeAttempt(stateHash: string, now: number): Promise<ConnectAttempt | null>;
  finishAttempt(stateHash: string, status: AttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<ConnectAttempt | null>;
  /** Creates or replaces the connection. Plans of a different athlete go; the same athlete's plans and history stay. */
  connect(uid: string, init: { token: string; athleteId: string; scope: string[] }, now: number): Promise<{ guard: SyncGuard } | null>;
  /** Hides the connection at once (status disconnecting, running syncs fenced off) and deletes its plans. False when none. */
  beginDisconnect(uid: string, now: number): Promise<boolean>;
  /** Removes the connection after its token was revoked (or given up on). */
  finishDisconnect(uid: string, connVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: SyncGuard; conn: IntervalsConnection } | null>;
  update(g: SyncGuard, patch: Partial<IntervalsConnection>): Promise<boolean>;
  /** Intervals.icu's plans only (removed ones included: callers decide). */
  listPlanned(uid: string, start?: string, end?: string): Promise<PlannedWorkoutDoc[]>;
  writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[]): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
}

const CHUNK = 200;

export class FirestoreIntervalsStore implements IntervalsStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('intervals'); }
  private plans(uid: string) { return this.userRef(uid).collection('plannedWorkouts'); }
  private attempt(h: string) { return this.db.collection('intervalsAttempts').doc(h); }

  async getConnection(uid: string) {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as IntervalsConnection) : null;
  }

  // deleteAt: Firestore's TTL policy on intervalsAttempts removes old attempts (scripts/tasks/provision.sh).
  async createAttempt(h: string, a: ConnectAttempt) { await this.attempt(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) }); }

  async takeAttempt(h: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attempt(h));
      const a = snap.data() as ConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attempt(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: AttemptStatus, error: string | null) {
    // The verifier is not needed any more.
    await this.attempt(h).update({ status, error, verifier: '' }).catch(() => undefined);
  }

  async getAttempt(h: string) {
    const snap = await this.attempt(h).get();
    return snap.exists ? (snap.data() as ConnectAttempt) : null;
  }

  async connect(uid: string, init: { token: string; athleteId: string; scope: string[] }, now: number) {
    const result = await this.db.runTransaction(async (tx) => {
      const [user, old] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      if (!user.exists || (user.data() as UserDoc).deleting) return null;
      const prev = old.data() as IntervalsConnection | undefined;
      const connVersion = (prev?.connVersion ?? 0) + 1;
      const conn: IntervalsConnection = {
        provider: 'intervals', connVersion, token: init.token, athleteId: init.athleteId, scope: init.scope, status: 'syncing', errorCode: null,
        connectedAt: now, lastSyncAt: null, lastAttemptAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0, planned: 0, readFrom: null, readTo: null,
      };
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: (user.data() as UserDoc).generation, connVersion }, sameAthlete: prev?.athleteId === init.athleteId && prev.status !== 'disconnecting' };
    });
    if (!result) return null;
    // Another Intervals.icu athlete's plans must never mix with this one's.
    if (!result.sameAthlete) await deleteProviderPlans(this.db, uid, 'intervals');
    return { guard: result.guard };
  }

  async beginDisconnect(uid: string, now: number) {
    const ok = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as IntervalsConnection | undefined;
      if (!c) return false;
      tx.update(this.connRef(uid), { status: 'disconnecting', connVersion: c.connVersion + 1, notBefore: now, leaseUntil: 0, revokeAttempts: 0 });
      return true;
    });
    if (ok) await deleteProviderPlans(this.db, uid, 'intervals');
    return ok;
  }

  async finishDisconnect(uid: string, connVersion: number) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as IntervalsConnection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === connVersion) tx.delete(this.connRef(uid));
    });
  }

  private async check(tx: FirebaseFirestore.Transaction, g: SyncGuard): Promise<IntervalsConnection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined, c = conn.data() as IntervalsConnection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connVersion !== g.connVersion) return null;
    return c;
  }

  async lease(uid: string, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, conn] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined, c = conn.data() as IntervalsConnection | undefined;
      if (!u || u.deleting || !c || c.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: { ...c, leaseUntil: now + ms } };
    });
  }

  async update(g: SyncGuard, patch: Partial<IntervalsConnection>) {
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
    return snap.docs.map((d) => d.data() as PlannedWorkoutDoc).filter((d) => providerOf(d) === 'intervals');
  }

  async writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[]) {
    for (let i = 0; i < upserts.length || i === 0; i += CHUNK) {
      const chunk = upserts.slice(i, i + CHUNK);
      const ok = await this.db.runTransaction(async (tx) => {
        if (!(await this.check(tx, g))) return false;
        for (const u of chunk) tx.set(this.plans(g.uid).doc(u.key), u);
        return true;
      });
      if (!ok) return false;
      if (!upserts.length) break;
    }
    return true;
  }

  async dueConnections(now: number, limit: number) {
    const snap = await this.db.collectionGroup('integrations').where('provider', '==', 'intervals').where('notBefore', '<=', now).limit(limit).get();
    const out: string[] = [];
    for (const d of snap.docs) {
      const c = d.data() as IntervalsConnection;
      const uid = d.ref.parent.parent?.id;
      if (uid && c.status !== 'reconnect' && !c.sample && c.leaseUntil <= now) out.push(uid);
    }
    return out;
  }
}
