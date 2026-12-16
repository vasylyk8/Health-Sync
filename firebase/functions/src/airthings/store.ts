/**
 * Firestore state for Airthings connections (`users/{uid}/integrations/airthings`).
 *
 * Every sync write is fenced by `generation` (account generation) and `connVersion` (connection version),
 * matching `sources/store.ts` so disconnect, reconnect, or account deletion never races with an in-flight sync.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { AirthingsErrorCode } from './client.js';

export type AirthingsStatus = 'syncing' | 'ok' | 'reconnect' | 'error' | 'disconnecting' | 'disconnected';
export type AirthingsSyncError = AirthingsErrorCode | 'crypto' | 'internal';

export interface AirthingsSyncGuard {
  uid: string;
  generation: number;
  connVersion: number;
}

export interface AirthingsConnection {
  provider: 'airthings';
  connVersion: number;
  /** KMS ciphertext of JSON { clientId, clientSecret } (bound to uid). Null when disconnecting. */
  credentials: string | null;
  status: AirthingsStatus;
  errorCode: AirthingsSyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastFullReconcileAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  /** Devices (rooms) with readings at the last sync. */
  rooms: number;
  /** Local dates with at least one reading. */
  days: number;
  /** Local dates KROK stored a daily row for (last 800), so dates emptied at Airthings are removed. */
  knownDays: string[];
}

export interface AirthingsStore {
  getConnection(uid: string): Promise<AirthingsConnection | null>;
  connect(uid: string, credentials: string, now: number): Promise<{ guard: AirthingsSyncGuard; prevVersion: number } | null>;
  beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number } | null>;
  finishDisconnect(uid: string, disconnectVersion: number): Promise<void>;
  /** Takes the sync lease; also returns the phone's timezone from users/{uid}.tz (days are local dates). */
  lease(uid: string, now: number, ms: number): Promise<{ guard: AirthingsSyncGuard; conn: AirthingsConnection; tz: string | null } | null>;
  update(g: AirthingsSyncGuard, patch: Partial<AirthingsConnection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
}

const empty = (connVersion: number): AirthingsConnection => ({
  provider: 'airthings',
  connVersion,
  credentials: null,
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
  rooms: 0,
  days: 0,
  knownDays: [],
});

type UserDoc = { generation?: number; deleting?: boolean; tz?: string } | undefined;

export class FirestoreAirthingsStore implements AirthingsStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('airthings'); }

  async getConnection(uid: string): Promise<AirthingsConnection | null> {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as AirthingsConnection) : null;
  }

  async connect(uid: string, credentials: string, now: number): Promise<{ guard: AirthingsSyncGuard; prevVersion: number } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as UserDoc;
      if (!user || user.deleting) return null;
      const prevVersion = connSnap.exists ? (connSnap.data() as AirthingsConnection).connVersion : 0;
      const connVersion = prevVersion + 1;
      tx.set(this.connRef(uid), { ...empty(connVersion), credentials, status: 'syncing', connectedAt: now, notBefore: 0 } satisfies AirthingsConnection);
      return { guard: { uid, generation: user.generation ?? 0, connVersion }, prevVersion };
    });
  }

  async beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number } | null> {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return null;
      const prev = snap.data() as AirthingsConnection;
      if (prev.status === 'disconnected') return null;
      const disconnectVersion = prev.connVersion + 1;
      // The stored client id and secret are deleted here, before the data: nothing can read Airthings after this.
      tx.update(this.connRef(uid), { connVersion: disconnectVersion, credentials: null, status: 'disconnecting', errorCode: null, leaseUntil: now + 600_000 });
      return { oldVersion: prev.connVersion, disconnectVersion };
    });
  }

  async finishDisconnect(uid: string, disconnectVersion: number): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return;
      const cur = snap.data() as AirthingsConnection;
      // Keep only the monotonic connVersion counter so a reconnect can never reuse an old worker's guard.
      if (cur.connVersion === disconnectVersion && cur.status === 'disconnecting') tx.set(this.connRef(uid), empty(disconnectVersion));
    });
  }

  async lease(uid: string, now: number, ms: number): Promise<{ guard: AirthingsSyncGuard; conn: AirthingsConnection; tz: string | null } | null> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const user = userSnap.data() as UserDoc;
      if (!user || user.deleting || !connSnap.exists) return null;
      const conn = connSnap.data() as AirthingsConnection;
      if (!conn.credentials || conn.status === 'disconnecting' || conn.status === 'disconnected' || conn.status === 'reconnect') return null;
      if (conn.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms, lastAttemptAt: now });
      return {
        guard: { uid, generation: user.generation ?? 0, connVersion: conn.connVersion },
        conn: { ...conn, leaseUntil: now + ms, lastAttemptAt: now },
        tz: typeof user.tz === 'string' ? user.tz : null,
      };
    });
  }

  async update(g: AirthingsSyncGuard, patch: Partial<AirthingsConnection>): Promise<boolean> {
    return this.db.runTransaction(async (tx) => {
      const [userSnap, connSnap] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
      const user = userSnap.data() as UserDoc;
      if (!user || user.deleting || (user.generation ?? 0) !== g.generation || !connSnap.exists) return false;
      const cur = connSnap.data() as AirthingsConnection;
      if (cur.connVersion !== g.connVersion || cur.status === 'disconnecting' || cur.status === 'disconnected') return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number): Promise<string[]> {
    const snap = await this.db
      .collectionGroup('integrations')
      .where('provider', '==', 'airthings')
      .where('notBefore', '<=', now)
      .limit(limit)
      .get();
    const uids: string[] = [];
    for (const doc of snap.docs) {
      const data = doc.data() as AirthingsConnection;
      if (!data.credentials || data.leaseUntil > now) continue;
      if (data.status !== 'ok' && data.status !== 'syncing' && data.status !== 'error') continue;
      const uid = doc.ref.parent.parent?.id;
      if (uid) uids.push(uid);
    }
    return uids;
  }
}
