/**
 * Where Wahoo connection state lives:
 *   users/{uid}/integrations/wahoo      encrypted tokens, providerUserId, sync state, knownWorkoutIds (WahooConnection)
 *   wahooAttempts/{sha256(state)}       one sign-in in progress (10 minutes, single use, TTL deleteAt)
 * Imported data lives in the §2a provider store (ext.wahoo.workout, ext.wahoo.daily), never in Apple Health tables.
 *
 * Every sync write is fenced by connVersion + account generation. Disconnect atomically increments connVersion
 * BEFORE purgeProvider runs so any in-flight sync is discarded and cannot restore records after disconnect.
 * Encrypted tokens are kept briefly while status === 'disconnecting' so the decrypt-only sync identity can revoke
 * Wahoo permissions (DELETE /v1/permissions), then cleared in finishDisconnect.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { SyncGuard } from '../finalsurge/store.js';
import type { UserDoc } from '../store/types.js';
import type { WahooErrorCode } from './client.js';

export type WahooStatus = 'syncing' | 'ok' | 'reconnect' | 'error' | 'disconnecting' | 'disconnected';
export type WahooSyncError = WahooErrorCode | 'crypto' | 'internal';

export interface WahooConnection {
  provider: 'wahoo';
  connVersion: number;
  /** Wahoo numeric user id as string, used to route workout_summary webhooks to this KROK account. */
  providerUserId: string | null;
  /** KMS ciphertext of JSON { accessToken, refreshToken, expiresAt } (bound to uid). Null when disconnected or sample. */
  tokens: string | null;
  scope: string[];
  status: WahooStatus;
  errorCode: WahooSyncError | null;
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

export type WahooAttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';

export interface WahooConnectAttempt {
  uid: string;
  createdAt: number;
  expiresAt: number;
  status: WahooAttemptStatus;
  error: string | null;
}

export const ATTEMPT_MS = 10 * 60_000;

export interface WahooStore {
  getConnection(uid: string): Promise<WahooConnection | null>;
  createAttempt(stateHash: string, a: WahooConnectAttempt): Promise<void>;
  takeAttempt(stateHash: string, now: number): Promise<WahooConnectAttempt | null>;
  finishAttempt(stateHash: string, status: WahooAttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<WahooConnectAttempt | null>;
  connect(uid: string, init: { tokens: string; providerUserId: string; scope: string[] }, now: number): Promise<{ guard: SyncGuard; prevVersion: number } | null>;
  beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number; hasTokens: boolean } | null>;
  updateDisconnecting(uid: string, disconnectVersion: number, patch: Partial<Pick<WahooConnection, 'tokens' | 'revokeAttempts'>>): Promise<void>;
  finishDisconnect(uid: string, disconnectVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: SyncGuard; conn: WahooConnection } | null>;
  update(g: SyncGuard, patch: Partial<WahooConnection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
  findUidByProviderUserId(providerUserId: string): Promise<string | null>;
}

export class FirestoreWahooStore implements WahooStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('wahoo'); }
  private attempt(h: string) { return this.db.collection('wahooAttempts').doc(h); }

  async getConnection(uid: string) {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as WahooConnection) : null;
  }

  async createAttempt(h: string, a: WahooConnectAttempt) {
    await this.attempt(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) });
  }

  async takeAttempt(h: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attempt(h));
      const a = snap.data() as WahooConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attempt(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: WahooAttemptStatus, error: string | null) {
    await this.attempt(h).update({ status, error }).catch(() => undefined);
  }

  async getAttempt(h: string) {
    const snap = await this.attempt(h).get();
    return snap.exists ? (snap.data() as WahooConnectAttempt) : null;
  }

  async connect(uid: string, init: { tokens: string; providerUserId: string; scope: string[] }, now: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, old] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      if (!user.exists || (user.data() as UserDoc).deleting) return null;
      const prev = old.data() as WahooConnection | undefined;
      const prevVersion = prev?.connVersion ?? 0;
      const connVersion = prevVersion + 1;
      const conn: WahooConnection = {
        provider: 'wahoo',
        connVersion,
        providerUserId: init.providerUserId,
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
      const c = snap.data() as WahooConnection | undefined;
      if (!c || c.status === 'disconnected') return null;
      const oldVersion = c.connVersion;
      const disconnectVersion = oldVersion + 1;
      const hasTokens = typeof c.tokens === 'string' && c.tokens.length > 0 && !c.sample;
      tx.update(this.connRef(uid), {
        status: 'disconnecting',
        connVersion: disconnectVersion,
        providerUserId: null,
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

  async updateDisconnecting(uid: string, disconnectVersion: number, patch: Partial<Pick<WahooConnection, 'tokens' | 'revokeAttempts'>>) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as WahooConnection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
        tx.update(this.connRef(uid), patch);
      }
    });
  }

  async finishDisconnect(uid: string, disconnectVersion: number) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as WahooConnection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
        tx.update(this.connRef(uid), {
          status: 'disconnected',
          providerUserId: null,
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

  private async check(tx: FirebaseFirestore.Transaction, g: SyncGuard): Promise<WahooConnection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined;
    const c = conn.data() as WahooConnection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connVersion !== g.connVersion) return null;
    return c;
  }

  async lease(uid: string, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, snap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      const c = snap.data() as WahooConnection | undefined;
      if (!u || u.deleting || !c || c.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: { ...c, leaseUntil: now + ms } };
    });
  }

  async update(g: SyncGuard, patch: Partial<WahooConnection>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number) {
    const snap = await this.db.collectionGroup('integrations')
      .where('provider', '==', 'wahoo')
      .where('notBefore', '<=', now)
      .limit(limit * 2)
      .get();
    const out: string[] = [];
    for (const d of snap.docs) {
      const c = d.data() as WahooConnection;
      if (c.status === 'reconnect' || c.status === 'disconnecting' || c.status === 'disconnected' || c.sample || c.leaseUntil > now) continue;
      const uid = d.ref.parent.parent?.id;
      if (uid) out.push(uid);
      if (out.length >= limit) break;
    }
    return out;
  }

  async findUidByProviderUserId(providerUserId: string) {
    const snap = await this.db.collectionGroup('integrations')
      .where('provider', '==', 'wahoo')
      .where('providerUserId', '==', providerUserId)
      .limit(2)
      .get();
    for (const d of snap.docs) {
      const c = d.data() as WahooConnection;
      if (c.status === 'disconnected' || c.status === 'disconnecting' || c.sample) continue;
      const uid = d.ref.parent.parent?.id;
      if (uid) return uid;
    }
    return null;
  }
}
