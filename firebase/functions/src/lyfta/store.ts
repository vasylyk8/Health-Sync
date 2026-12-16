/**
 * Firestore state for Lyfta connections (`users/{uid}/integrations/lyfta`) and single-use OAuth attempts
 * (`lyftaAttempts/{stateHash}`, TTL on `deleteAt`).
 *
 * Every sync write is fenced by `generation` (account generation) and `connVersion` (connection version),
 * matching `sources/store.ts` so disconnect, reconnect, or account deletion never races with an in-flight sync.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { LyftaErrorCode } from './client.js';

export type LyftaStatus = 'syncing' | 'ok' | 'needs_reconnect' | 'error' | 'disconnecting' | 'disconnected';
export type LyftaSyncError = LyftaErrorCode | 'crypto' | 'internal';

export interface LyftaSyncGuard {
  uid: string;
  generation: number;
  connVersion: number;
}

export interface LyftaConnection {
  provider: 'lyfta';
  connVersion: number;
  /** KMS ciphertext of JSON { accessToken, refreshToken, expiresAt } (bound to uid). Null when disconnecting or sample. */
  tokens: string | null;
  scope: string[];
  status: LyftaStatus;
  errorCode: LyftaSyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastFullReconcileAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  workouts: number;
  /** Map of imported providerId -> startMs (capped at 5,000), used to detect deletions via /workouts/summary. */
  knownIds: Record<string, number>;
  sample?: boolean;
}

export type LyftaAttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';

export interface LyftaConnectAttempt {
  uid: string;
  verifier: string;
  createdAt: number;
  expiresAt: number;
  status: LyftaAttemptStatus;
  error: string | null;
}

export const ATTEMPT_MS = 10 * 60_000;
export const MAX_KNOWN_IDS = 5000;

export interface LyftaStore {
  getConnection(uid: string): Promise<LyftaConnection | null>;
  createAttempt(stateHash: string, a: LyftaConnectAttempt): Promise<void>;
  takeAttempt(stateHash: string, now: number): Promise<LyftaConnectAttempt | null>;
  finishAttempt(stateHash: string, status: LyftaAttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<LyftaConnectAttempt | null>;
  connect(uid: string, init: { tokens: string; scope: string[] }, now: number): Promise<{ guard: LyftaSyncGuard; prevVersion: number } | null>;
  beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number; tokens: string | null } | null>;
  finishDisconnect(uid: string, disconnectVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: LyftaSyncGuard; conn: LyftaConnection } | null>;
  update(g: LyftaSyncGuard, patch: Partial<LyftaConnection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
}

export class FirestoreLyftaStore implements LyftaStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('lyfta'); }
  private attemptRef(h: string) { return this.db.collection('lyftaAttempts').doc(h); }

  async getConnection(uid: string): Promise<LyftaConnection | null> {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as LyftaConnection) : null;
  }

  async createAttempt(h: string, a: LyftaConnectAttempt): Promise<void> {
    await this.attemptRef(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) });
  }

  async takeAttempt(h: string, now: number): Promise<LyftaConnectAttempt | null> {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attemptRef(h));
      const a = snap.data() as LyftaConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attemptRef(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: LyftaAttemptStatus, error: string | null): Promise<void> {
    await this.attemptRef(h).update({ status, error }).catch(() => undefined);
  }

  async getAttempt(h: string): Promise<LyftaConnectAttempt | null> {
    const snap = await this.attemptRef(h).get();
    return snap.exists ? (snap.data() as LyftaConnectAttempt) : null;
  }

  async connect(uid: string, init: { tokens: string; scope: string[] }, now: number): Promise<{ guard: LyftaSyncGuard; prevVersion: number } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as { generation?: number; deleting?: boolean } | undefined;
      if (!user || user.deleting) return null;
      const prev = connSnap.exists ? (connSnap.data() as LyftaConnection) : null;
      const prevVersion = prev?.connVersion ?? 0;
      const connVersion = prevVersion + 1;
      const doc: LyftaConnection = {
        provider: 'lyfta',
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
        knownIds: {},
      };
      tx.set(this.connRef(uid), doc);
      return { guard: { uid, generation: user.generation ?? 0, connVersion }, prevVersion };
    });
  }

  async beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number; tokens: string | null } | null> {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return null;
      const prev = snap.data() as LyftaConnection;
      if (prev.status === 'disconnected') return null;
      const oldVersion = prev.connVersion;
      const disconnectVersion = oldVersion + 1;
      tx.update(this.connRef(uid), {
        connVersion: disconnectVersion,
        tokens: null,
        status: 'disconnecting',
        errorCode: null,
        leaseUntil: now + 600_000,
      });
      return { oldVersion, disconnectVersion, tokens: prev.tokens };
    });
  }

  async finishDisconnect(uid: string, disconnectVersion: number): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return;
      const cur = snap.data() as LyftaConnection;
      if (cur.connVersion === disconnectVersion && cur.status === 'disconnecting') {
        // Keep only the monotonic connVersion counter so a reconnect can never reuse an old worker's guard.
        tx.set(this.connRef(uid), {
          provider: 'lyfta',
          connVersion: disconnectVersion,
          tokens: null,
          scope: [],
          status: 'disconnected',
          errorCode: null,
          connectedAt: 0,
          lastSyncAt: null,
          lastAttemptAt: null,
          lastFullReconcileAt: null,
          initialDone: false,
          notBefore: Number.MAX_SAFE_INTEGER,
          failures: 0,
          leaseUntil: 0,
          workouts: 0,
          knownIds: {},
        } satisfies LyftaConnection);
      }
    });
  }

  async lease(uid: string, now: number, ms: number): Promise<{ guard: LyftaSyncGuard; conn: LyftaConnection } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as { generation?: number; deleting?: boolean } | undefined;
      if (!user || user.deleting || !connSnap.exists) return null;
      const conn = connSnap.data() as LyftaConnection;
      if (conn.sample || !conn.tokens || conn.status === 'disconnecting' || conn.status === 'disconnected' || conn.status === 'needs_reconnect') return null;
      if (conn.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms, lastAttemptAt: now });
      return { guard: { uid, generation: user.generation ?? 0, connVersion: conn.connVersion }, conn: { ...conn, leaseUntil: now + ms, lastAttemptAt: now } };
    });
  }

  async update(g: LyftaSyncGuard, patch: Partial<LyftaConnection>): Promise<boolean> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
      const user = userSnap.data() as { generation?: number; deleting?: boolean } | undefined;
      if (!user || user.deleting || (user.generation ?? 0) !== g.generation || !connSnap.exists) return false;
      const cur = connSnap.data() as LyftaConnection;
      if (cur.connVersion !== g.connVersion || cur.status === 'disconnecting' || cur.status === 'disconnected') return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number): Promise<string[]> {
    const snap = await this.db
      .collectionGroup('integrations')
      .where('provider', '==', 'lyfta')
      .where('notBefore', '<=', now)
      .limit(limit)
      .get();
    const uids: string[] = [];
    for (const doc of snap.docs) {
      const data = doc.data() as LyftaConnection;
      if (data.sample || !data.tokens || data.leaseUntil > now) continue;
      if (data.status !== 'ok' && data.status !== 'syncing' && data.status !== 'error') continue;
      const uid = doc.ref.parent.parent?.id;
      if (uid) uids.push(uid);
    }
    return uids;
  }
}
