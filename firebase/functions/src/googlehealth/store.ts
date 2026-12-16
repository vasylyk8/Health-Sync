/**
 * Firestore state for Google Health connections (`users/{uid}/integrations/googlehealth`) and single-use OAuth attempts
 * (`googleHealthAttempts/{stateHash}`, TTL on `deleteAt`).
 *
 * Every sync write is fenced by `generation` (account generation) and `connVersion` (connection version),
 * matching `sources/store.ts` so disconnect, reconnect, or account deletion never races with an in-flight sync.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { GoogleHealthErrorCode } from './client.js';

export type GoogleHealthStatus = 'syncing' | 'ok' | 'needs_reconnect' | 'error' | 'disconnecting' | 'disconnected';
export type GoogleHealthSyncError = GoogleHealthErrorCode | 'crypto' | 'internal';

export interface GoogleHealthSyncGuard {
  uid: string;
  generation: number;
  connVersion: number;
}

export interface GoogleHealthConnection {
  provider: 'googlehealth';
  connVersion: number;
  /** KMS ciphertext of JSON { accessToken, refreshToken, expiresAt } (bound to uid). Null when disconnecting or sample. */
  tokens: string | null;
  scope: string[];
  status: GoogleHealthStatus;
  errorCode: GoogleHealthSyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastFullReconcileAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  workouts: number;
  /** Local dates with at least one daily value. */
  days: number;
  /** Map of imported providerId -> startMs (capped at 5,000), used to detect deleted workouts. */
  knownIds: Record<string, number>;
  /** Local dates KROK stored a daily row for (last 800), so dates emptied at Google are removed. */
  knownDays?: string[];
  sample?: boolean;
}

export type GoogleHealthAttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';

export interface GoogleHealthConnectAttempt {
  uid: string;
  verifier: string;
  createdAt: number;
  expiresAt: number;
  status: GoogleHealthAttemptStatus;
  error: string | null;
}

export const ATTEMPT_MS = 10 * 60_000;
export const MAX_KNOWN_IDS = 5000;

export interface GoogleHealthStore {
  getConnection(uid: string): Promise<GoogleHealthConnection | null>;
  createAttempt(stateHash: string, a: GoogleHealthConnectAttempt): Promise<void>;
  takeAttempt(stateHash: string, now: number): Promise<GoogleHealthConnectAttempt | null>;
  finishAttempt(stateHash: string, status: GoogleHealthAttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<GoogleHealthConnectAttempt | null>;
  connect(uid: string, init: { tokens: string; scope: string[] }, now: number): Promise<{ guard: GoogleHealthSyncGuard; prevVersion: number } | null>;
  beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number; tokens: string | null } | null>;
  finishDisconnect(uid: string, disconnectVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: GoogleHealthSyncGuard; conn: GoogleHealthConnection } | null>;
  update(g: GoogleHealthSyncGuard, patch: Partial<GoogleHealthConnection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
}

export class FirestoreGoogleHealthStore implements GoogleHealthStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('googlehealth'); }
  private attemptRef(h: string) { return this.db.collection('googleHealthAttempts').doc(h); }

  async getConnection(uid: string): Promise<GoogleHealthConnection | null> {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as GoogleHealthConnection) : null;
  }

  async createAttempt(h: string, a: GoogleHealthConnectAttempt): Promise<void> {
    await this.attemptRef(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) });
  }

  async takeAttempt(h: string, now: number): Promise<GoogleHealthConnectAttempt | null> {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attemptRef(h));
      const a = snap.data() as GoogleHealthConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attemptRef(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: GoogleHealthAttemptStatus, error: string | null): Promise<void> {
    await this.attemptRef(h).update({ status, error }).catch(() => undefined);
  }

  async getAttempt(h: string): Promise<GoogleHealthConnectAttempt | null> {
    const snap = await this.attemptRef(h).get();
    return snap.exists ? (snap.data() as GoogleHealthConnectAttempt) : null;
  }

  async connect(uid: string, init: { tokens: string; scope: string[] }, now: number): Promise<{ guard: GoogleHealthSyncGuard; prevVersion: number } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as { generation?: number; deleting?: boolean } | undefined;
      if (!user || user.deleting) return null;
      const prev = connSnap.exists ? (connSnap.data() as GoogleHealthConnection) : null;
      const prevVersion = prev?.connVersion ?? 0;
      const connVersion = prevVersion + 1;
      const doc: GoogleHealthConnection = {
        provider: 'googlehealth',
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
      const prev = snap.data() as GoogleHealthConnection;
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
      const cur = snap.data() as GoogleHealthConnection;
      if (cur.connVersion === disconnectVersion && cur.status === 'disconnecting') {
        // Keep only the monotonic connVersion counter so a reconnect can never reuse an old worker's guard.
        tx.set(this.connRef(uid), {
          provider: 'googlehealth',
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
          days: 0,
          knownIds: {},
          knownDays: [],
        } satisfies GoogleHealthConnection);
      }
    });
  }

  async lease(uid: string, now: number, ms: number): Promise<{ guard: GoogleHealthSyncGuard; conn: GoogleHealthConnection } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as { generation?: number; deleting?: boolean } | undefined;
      if (!user || user.deleting || !connSnap.exists) return null;
      const conn = connSnap.data() as GoogleHealthConnection;
      if (conn.sample || !conn.tokens || conn.status === 'disconnecting' || conn.status === 'disconnected' || conn.status === 'needs_reconnect') return null;
      if (conn.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms, lastAttemptAt: now });
      return { guard: { uid, generation: user.generation ?? 0, connVersion: conn.connVersion }, conn: { ...conn, leaseUntil: now + ms, lastAttemptAt: now } };
    });
  }

  async update(g: GoogleHealthSyncGuard, patch: Partial<GoogleHealthConnection>): Promise<boolean> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
      const user = userSnap.data() as { generation?: number; deleting?: boolean } | undefined;
      if (!user || user.deleting || (user.generation ?? 0) !== g.generation || !connSnap.exists) return false;
      const cur = connSnap.data() as GoogleHealthConnection;
      if (cur.connVersion !== g.connVersion || cur.status === 'disconnecting' || cur.status === 'disconnected') return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number): Promise<string[]> {
    const snap = await this.db
      .collectionGroup('integrations')
      .where('provider', '==', 'googlehealth')
      .where('notBefore', '<=', now)
      .limit(limit)
      .get();
    const uids: string[] = [];
    for (const doc of snap.docs) {
      const data = doc.data() as GoogleHealthConnection;
      if (data.sample || !data.tokens || data.leaseUntil > now) continue;
      if (data.status !== 'ok' && data.status !== 'syncing' && data.status !== 'error') continue;
      const uid = doc.ref.parent.parent?.id;
      if (uid) uids.push(uid);
    }
    return uids;
  }
}
