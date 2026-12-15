/**
 * Where Withings connection state lives:
 *   users/{uid}/integrations/withings     encrypted tokens, sync state, and knownWorkoutIds map (WithingsConnection)
 *   withingsAttempts/{sha256(state)}      one sign-in in progress (10 minutes, single use, TTL deleteAt)
 * Imported data lives in the §2a provider store (ext.withings.daily, ext.withings.workout), never in Apple Health tables.
 *
 * Every sync write is fenced by connVersion + account generation. Disconnect atomically increments connVersion
 * BEFORE purgeProvider runs so any in-flight sync is discarded and cannot restore records after disconnect.
 * Encrypted tokens are kept briefly while status === 'disconnecting' so the decrypt-only sync identity can revoke
 * Withings access, then cleared in finishDisconnect (leaving a minimal 'disconnected' tombstone so connVersion stays monotonic).
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { SyncGuard } from '../finalsurge/store.js';
import type { UserDoc } from '../store/types.js';
import type { WithingsErrorCode } from './client.js';

export type WithingsStatus = 'syncing' | 'ok' | 'reconnect' | 'error' | 'disconnecting' | 'disconnected';
export type WithingsSyncError = WithingsErrorCode | 'crypto' | 'internal';

export interface WithingsConnection {
  provider: 'withings';
  connVersion: number;
  /** KMS ciphertext of JSON { accessToken, refreshToken, expiresAt, userid } (bound to uid). Null when disconnected or sample. */
  tokens: string | null;
  scope: string[];
  status: WithingsStatus;
  errorCode: WithingsSyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastFullReconcileAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  workouts: number;
  days: number;
  /** Map of imported workout providerId -> endMs (capped at 5,000), used to detect deletions. */
  knownWorkoutIds: Record<string, number>;
  revokeAttempts?: number;
  sample?: boolean;
}

export type WithingsAttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';

export interface WithingsConnectAttempt {
  uid: string;
  createdAt: number;
  expiresAt: number;
  status: WithingsAttemptStatus;
  error: string | null;
}

export const ATTEMPT_MS = 10 * 60_000;

export interface WithingsStore {
  getConnection(uid: string): Promise<WithingsConnection | null>;
  createAttempt(stateHash: string, a: WithingsConnectAttempt): Promise<void>;
  takeAttempt(stateHash: string, now: number): Promise<WithingsConnectAttempt | null>;
  finishAttempt(stateHash: string, status: WithingsAttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<WithingsConnectAttempt | null>;
  connect(uid: string, init: { tokens: string; scope: string[] }, now: number): Promise<{ guard: SyncGuard; prevVersion: number } | null>;
  /**
   * Atomically increments connVersion (fencing any in-flight sync), marks status disconnecting, and clears counts.
   * Keeps encrypted tokens briefly if present so the decrypt-only sync identity can revoke access at Withings.
   */
  beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number; hasTokens: boolean } | null>;
  finishDisconnect(uid: string, disconnectVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: SyncGuard; conn: WithingsConnection } | null>;
  update(g: SyncGuard, patch: Partial<WithingsConnection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
}

export class FirestoreWithingsStore implements WithingsStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('withings'); }
  private attempt(h: string) { return this.db.collection('withingsAttempts').doc(h); }

  async getConnection(uid: string) {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as WithingsConnection) : null;
  }

  async createAttempt(h: string, a: WithingsConnectAttempt) {
    await this.attempt(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) });
  }

  async takeAttempt(h: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attempt(h));
      const a = snap.data() as WithingsConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attempt(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: WithingsAttemptStatus, error: string | null) {
    await this.attempt(h).update({ status, error }).catch(() => undefined);
  }

  async getAttempt(h: string) {
    const snap = await this.attempt(h).get();
    return snap.exists ? (snap.data() as WithingsConnectAttempt) : null;
  }

  async connect(uid: string, init: { tokens: string; scope: string[] }, now: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, old] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      if (!user.exists || (user.data() as UserDoc).deleting) return null;
      const prev = old.data() as WithingsConnection | undefined;
      const prevVersion = prev?.connVersion ?? 0;
      const connVersion = prevVersion + 1;
      const conn: WithingsConnection = {
        provider: 'withings',
        connVersion,
        tokens: init.tokens,
        scope: init.scope,
        status: 'syncing',
        errorCode: null,
        connectedAt: now,
        lastSyncAt: null,
        lastAttemptAt: null,
        lastFullReconcileAt: null,
        initialDone: false,
        notBefore: 0,
        failures: 0,
        leaseUntil: 0,
        workouts: 0,
        days: 0,
        knownWorkoutIds: {},
      };
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: (user.data() as UserDoc).generation, connVersion }, prevVersion };
    });
  }

  async beginDisconnect(uid: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as WithingsConnection | undefined;
      if (!c || c.status === 'disconnected') return null;
      const oldVersion = c.connVersion;
      const disconnectVersion = oldVersion + 1;
      const hasTokens = typeof c.tokens === 'string' && c.tokens.length > 0 && !c.sample;
      tx.update(this.connRef(uid), {
        status: 'disconnecting',
        connVersion: disconnectVersion,
        tokens: hasTokens ? c.tokens : null,
        knownWorkoutIds: {},
        workouts: 0,
        days: 0,
        notBefore: now,
        leaseUntil: 0,
        revokeAttempts: 0,
      });
      return { oldVersion, disconnectVersion, hasTokens };
    });
  }

  async finishDisconnect(uid: string, disconnectVersion: number) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as WithingsConnection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
        // Keep a minimal tombstone doc so connVersion stays monotonically increasing across reconnects.
        tx.update(this.connRef(uid), {
          status: 'disconnected',
          tokens: null,
          knownWorkoutIds: {},
          workouts: 0,
          days: 0,
          leaseUntil: 0,
          notBefore: Number.MAX_SAFE_INTEGER,
        });
      }
    });
  }

  private async check(tx: FirebaseFirestore.Transaction, g: SyncGuard): Promise<WithingsConnection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined;
    const c = conn.data() as WithingsConnection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connVersion !== g.connVersion) return null;
    return c;
  }

  async lease(uid: string, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, snap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      const c = snap.data() as WithingsConnection | undefined;
      if (!u || u.deleting || !c || c.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: { ...c, leaseUntil: now + ms } };
    });
  }

  async update(g: SyncGuard, patch: Partial<WithingsConnection>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number) {
    const snap = await this.db.collectionGroup('integrations')
      .where('provider', '==', 'withings')
      .where('notBefore', '<=', now)
      .limit(limit * 2)
      .get();
    const out: string[] = [];
    for (const d of snap.docs) {
      const c = d.data() as WithingsConnection;
      if (c.status === 'reconnect' || c.status === 'disconnecting' || c.status === 'disconnected' || c.sample || c.leaseUntil > now) continue;
      const uid = d.ref.parent.parent?.id;
      if (uid) out.push(uid);
      if (out.length >= limit) break;
    }
    return out;
  }
}
