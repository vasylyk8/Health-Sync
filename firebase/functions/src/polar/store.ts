/**
 * Where Polar data lives (docs/integrations/plans/polar.md):
 *   users/{uid}/integrations/polar      encrypted v4/v3 tokens and sync state (PolarConnection)
 *   polarAttempts/{sha256(state)}       one sign-in in progress (10 minutes, single use, TTL deleteAt)
 *   ext.polar.workout / ext.polar.daily Parquet files + manifests via sources/store.ts
 * Clients can read none of these (firestore.rules); only Cloud Functions do.
 *
 * Every sync write is guarded by account generation, deleting flag, and connection connVersion.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { SyncGuard } from '../finalsurge/store.js';
import type { UserDoc } from '../store/types.js';
import type { PolarErrorCode } from './client.js';

export type PolarApiKind = 'v4' | 'v3';
export type PolarStatus = 'syncing' | 'ok' | 'reconnect' | 'error' | 'disconnecting';
export type PolarSubStatus = 'ok' | 'reconnect' | 'error';
export type PolarSyncError = PolarErrorCode | 'crypto' | 'internal';

export interface PolarV4Auth {
  /** KMS ciphertext of JSON `{ accessToken, refreshToken, expiresAt }`. Null on reviewer sample. */
  token: string | null;
  scope: string[];
  status: PolarSubStatus;
  errorCode: PolarSyncError | null;
  connectedAt: number;
  initialDone: boolean;
  /** Next older exclusive end date (YYYY-MM-DD) for progressive 365-day backfill; null when complete. */
  backfillCursor: string | null;
}

export interface PolarV3Auth {
  /** KMS ciphertext of JSON `{ accessToken, xUserId }`. Null on reviewer sample. */
  token: string | null;
  status: PolarSubStatus;
  errorCode: PolarSyncError | null;
  connectedAt: number;
}

export interface PolarConnection {
  provider: 'polar';
  connVersion: number;
  /** Bumped on every connectV4 / connectV3 call so an in-flight sync cannot overwrite newly added credentials. */
  authVersion: number;
  v4: PolarV4Auth | null;
  v3: PolarV3Auth | null;
  /** Top-level sha256(x_user_id) for fast Firestore webhook lookup without storing raw Polar user IDs. */
  v3UserKey: string | null;
  status: PolarStatus;
  errorCode: PolarSyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  workouts: number;
  days: number;
  revokeAttempts?: number;
  sample?: boolean;
}

export interface PolarGuard extends SyncGuard {
  authVersion: number;
}

export interface PolarDisconnectResult {
  connVersion: number;
  v4Token: string | null;
  v3Token: string | null;
}

export type PolarAttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';

export interface PolarConnectAttempt {
  uid: string;
  api: PolarApiKind;
  createdAt: number;
  expiresAt: number;
  status: PolarAttemptStatus;
  /** Fixed words for the app ("denied", "wrong_scope", "try_again"...), never provider text. */
  error: string | null;
}

export const POLAR_ATTEMPT_MS = 10 * 60_000;

export interface PolarStore {
  getConnection(uid: string): Promise<PolarConnection | null>;
  createAttempt(stateHash: string, a: PolarConnectAttempt): Promise<void>;
  takeAttempt(stateHash: string, now: number): Promise<PolarConnectAttempt | null>;
  finishAttempt(stateHash: string, status: PolarAttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<PolarConnectAttempt | null>;
  connectV4(uid: string, init: { token: string; scope: string[] }, now: number): Promise<{ guard: PolarGuard } | null>;
  connectV3(uid: string, init: { token: string; userKey: string }, now: number): Promise<{ guard: PolarGuard } | null>;
  beginDisconnect(uid: string, now: number): Promise<PolarDisconnectResult | null>;
  finishDisconnect(uid: string, connVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: PolarGuard; conn: PolarConnection } | null>;
  update(g: PolarGuard, patch: Partial<PolarConnection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
  findUidByV3UserKey(userKey: string): Promise<string | null>;
}

export class FirestorePolarStore implements PolarStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('polar'); }
  private attempt(h: string) { return this.db.collection('polarAttempts').doc(h); }

  async getConnection(uid: string): Promise<PolarConnection | null> {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as PolarConnection) : null;
  }

  async createAttempt(h: string, a: PolarConnectAttempt): Promise<void> {
    await this.attempt(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) });
  }

  async takeAttempt(h: string, now: number): Promise<PolarConnectAttempt | null> {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attempt(h));
      const a = snap.data() as PolarConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attempt(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: PolarAttemptStatus, error: string | null): Promise<void> {
    await this.attempt(h).update({ status, error }).catch(() => undefined);
  }

  async getAttempt(h: string): Promise<PolarConnectAttempt | null> {
    const snap = await this.attempt(h).get();
    return snap.exists ? (snap.data() as PolarConnectAttempt) : null;
  }

  async connectV4(uid: string, init: { token: string; scope: string[] }, now: number): Promise<{ guard: PolarGuard } | null> {
    return this.db.runTransaction(async (tx) => {
      const [user, oldSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      if (!u || u.deleting) return null;
      const old = oldSnap.exists ? (oldSnap.data() as PolarConnection) : null;
      const fresh = !old || old.status === 'disconnecting' || old.sample === true;
      const connVersion = fresh ? (old?.connVersion ?? 0) + 1 : old.connVersion;
      const authVersion = (old?.authVersion ?? 0) + 1;
      const v4: PolarV4Auth = {
        token: init.token,
        scope: init.scope,
        status: 'ok',
        errorCode: null,
        connectedAt: now,
        initialDone: fresh ? false : (old.v4?.initialDone ?? false),
        backfillCursor: fresh ? null : (old.v4?.backfillCursor ?? null),
      };
      const conn: PolarConnection = {
        provider: 'polar',
        connVersion,
        authVersion,
        v4,
        v3: fresh ? null : old.v3,
        v3UserKey: fresh ? null : old.v3UserKey,
        status: 'syncing',
        errorCode: null,
        connectedAt: fresh ? now : old.connectedAt,
        lastSyncAt: fresh ? null : old.lastSyncAt,
        lastAttemptAt: null,
        notBefore: 0,
        failures: 0,
        leaseUntil: 0,
        workouts: fresh ? 0 : old.workouts,
        days: fresh ? 0 : old.days,
      };
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: u.generation, connVersion, authVersion } };
    });
  }

  async connectV3(uid: string, init: { token: string; userKey: string }, now: number): Promise<{ guard: PolarGuard } | null> {
    return this.db.runTransaction(async (tx) => {
      const [user, oldSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      if (!u || u.deleting) return null;
      const old = oldSnap.exists ? (oldSnap.data() as PolarConnection) : null;
      const fresh = !old || old.status === 'disconnecting' || old.sample === true;
      const connVersion = fresh ? (old?.connVersion ?? 0) + 1 : old.connVersion;
      const authVersion = (old?.authVersion ?? 0) + 1;
      const v3: PolarV3Auth = {
        token: init.token,
        status: 'ok',
        errorCode: null,
        connectedAt: now,
      };
      const conn: PolarConnection = {
        provider: 'polar',
        connVersion,
        authVersion,
        v4: fresh ? null : old.v4,
        v3,
        v3UserKey: init.userKey,
        status: 'syncing',
        errorCode: null,
        connectedAt: fresh ? now : old.connectedAt,
        lastSyncAt: fresh ? null : old.lastSyncAt,
        lastAttemptAt: null,
        notBefore: 0,
        failures: 0,
        leaseUntil: 0,
        workouts: fresh ? 0 : old.workouts,
        days: fresh ? 0 : old.days,
      };
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: u.generation, connVersion, authVersion } };
    });
  }

  async beginDisconnect(uid: string, now: number): Promise<PolarDisconnectResult | null> {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return null;
      const c = snap.data() as PolarConnection;
      const out: PolarDisconnectResult = { connVersion: c.connVersion, v4Token: c.v4?.token ?? null, v3Token: c.v3?.token ?? null };
      if (c.status === 'disconnecting') return out;
      tx.update(this.connRef(uid), { status: 'disconnecting', v3UserKey: null, leaseUntil: 0, notBefore: now, revokeAttempts: 0, authVersion: (c.authVersion ?? 0) + 1 });
      return out;
    });
  }

  async finishDisconnect(uid: string, connVersion: number): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return;
      const c = snap.data() as PolarConnection;
      if (c.connVersion !== connVersion || c.status !== 'disconnecting') return;
      tx.delete(this.connRef(uid));
    });
  }

  async lease(uid: string, now: number, ms: number): Promise<{ guard: PolarGuard; conn: PolarConnection } | null> {
    return this.db.runTransaction(async (tx) => {
      const [user, snap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      if (!u || u.deleting || !snap.exists) return null;
      const conn = snap.data() as PolarConnection;
      if (conn.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      const authVersion = conn.authVersion ?? 0;
      return { guard: { uid, generation: u.generation, connVersion: conn.connVersion, authVersion }, conn: { ...conn, authVersion, leaseUntil: now + ms } };
    });
  }

  async update(g: PolarGuard, patch: Partial<PolarConnection>): Promise<boolean> {
    return this.db.runTransaction(async (tx) => {
      const [user, snap] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
      const u = user.data() as UserDoc | undefined;
      if (!u || u.deleting || u.generation !== g.generation || !snap.exists) return false;
      const c = snap.data() as PolarConnection;
      if (c.connVersion !== g.connVersion || (c.authVersion ?? 0) !== g.authVersion) return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number): Promise<string[]> {
    const q = await this.db.collectionGroup('integrations')
      .where('provider', '==', 'polar')
      .where('notBefore', '<=', now)
      .limit(limit)
      .get();
    const out: string[] = [];
    for (const d of q.docs) {
      const c = d.data() as PolarConnection;
      if (c.sample || c.status === 'disconnecting') continue;
      // Keep scheduling when at least one authorization is still healthy, even if the other needs reconnect.
      const hasHealthyAuth = (!!c.v4 && c.v4.status !== 'reconnect' && !!c.v4.token)
        || (!!c.v3 && c.v3.status !== 'reconnect' && !!c.v3.token);
      if (!hasHealthyAuth) continue;
      const uid = d.ref.parent.parent?.id;
      if (uid) out.push(uid);
    }
    return out;
  }

  async findUidByV3UserKey(userKey: string): Promise<string | null> {
    const q = await this.db.collectionGroup('integrations')
      .where('v3UserKey', '==', userKey)
      .limit(2)
      .get();
    for (const d of q.docs) {
      const c = d.data() as PolarConnection;
      if (c.provider === 'polar' && c.status !== 'disconnecting') return d.ref.parent.parent?.id ?? null;
    }
    return null;
  }
}
