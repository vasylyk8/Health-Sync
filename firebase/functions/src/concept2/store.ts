/**
 * Where Concept2 connection state lives:
 *   users/{uid}/integrations/concept2     encrypted tokens, sync state, and knownIds map (Concept2Connection)
 *   concept2Attempts/{sha256(state)}      one sign-in in progress (10 minutes, single use, TTL deleteAt)
 * Imported workouts live in the §2a provider store (ext.concept2.workout), never in Apple Health tables.
 *
 * Every sync write is fenced by connVersion + account generation. Disconnect atomically increments connVersion
 * BEFORE purgeProvider runs so any in-flight sync is discarded and cannot restore workouts after disconnect.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { SyncGuard } from '../finalsurge/store.js';
import type { UserDoc } from '../store/types.js';
import type { Concept2ErrorCode } from './client.js';

export type Concept2Status = 'syncing' | 'ok' | 'reconnect' | 'error' | 'disconnecting' | 'disconnected';
export type Concept2SyncError = Concept2ErrorCode | 'crypto' | 'internal';

export interface Concept2Connection {
  provider: 'concept2';
  connVersion: number;
  /** KMS ciphertext of JSON { accessToken, refreshToken, expiresAt } (bound to uid). Null when disconnecting or sample. */
  tokens: string | null;
  scope: string[];
  status: Concept2Status;
  errorCode: Concept2SyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastFullReconcileAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  workouts: number;
  /** Map of imported providerId -> endMs (capped at 5,000), used to detect deletions on recent and weekly full reconciles. */
  knownIds: Record<string, number>;
  sample?: boolean;
}

export type Concept2AttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';

export interface Concept2ConnectAttempt {
  uid: string;
  createdAt: number;
  expiresAt: number;
  status: Concept2AttemptStatus;
  error: string | null;
}

export const ATTEMPT_MS = 10 * 60_000;

export interface Concept2Store {
  getConnection(uid: string): Promise<Concept2Connection | null>;
  createAttempt(stateHash: string, a: Concept2ConnectAttempt): Promise<void>;
  takeAttempt(stateHash: string, now: number): Promise<Concept2ConnectAttempt | null>;
  finishAttempt(stateHash: string, status: Concept2AttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<Concept2ConnectAttempt | null>;
  connect(uid: string, init: { tokens: string; scope: string[] }, now: number): Promise<{ guard: SyncGuard; prevVersion: number } | null>;
  /**
   * Atomically increments connVersion (fencing any in-flight sync), marks status disconnecting, and clears tokens.
   * Returns oldVersion (to purge <= oldVersion) and disconnectVersion (to delete the doc once purged).
   */
  beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number } | null>;
  finishDisconnect(uid: string, disconnectVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: SyncGuard; conn: Concept2Connection } | null>;
  update(g: SyncGuard, patch: Partial<Concept2Connection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
}

export class FirestoreConcept2Store implements Concept2Store {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('concept2'); }
  private attempt(h: string) { return this.db.collection('concept2Attempts').doc(h); }

  async getConnection(uid: string) {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as Concept2Connection) : null;
  }

  async createAttempt(h: string, a: Concept2ConnectAttempt) {
    await this.attempt(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) });
  }

  async takeAttempt(h: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attempt(h));
      const a = snap.data() as Concept2ConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attempt(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: Concept2AttemptStatus, error: string | null) {
    await this.attempt(h).update({ status, error }).catch(() => undefined);
  }

  async getAttempt(h: string) {
    const snap = await this.attempt(h).get();
    return snap.exists ? (snap.data() as Concept2ConnectAttempt) : null;
  }

  async connect(uid: string, init: { tokens: string; scope: string[] }, now: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, old] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      if (!user.exists || (user.data() as UserDoc).deleting) return null;
      const prev = old.data() as Concept2Connection | undefined;
      const prevVersion = prev?.connVersion ?? 0;
      const connVersion = prevVersion + 1;
      const conn: Concept2Connection = {
        provider: 'concept2',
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
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: (user.data() as UserDoc).generation, connVersion }, prevVersion };
    });
  }

  async beginDisconnect(uid: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as Concept2Connection | undefined;
      if (!c) return null;
      const oldVersion = c.connVersion;
      const disconnectVersion = oldVersion + 1;
      tx.update(this.connRef(uid), {
        status: 'disconnecting',
        connVersion: disconnectVersion,
        tokens: null,
        knownIds: {},
        workouts: 0,
        notBefore: now,
        leaseUntil: 0,
      });
      return { oldVersion, disconnectVersion };
    });
  }

  async finishDisconnect(uid: string, disconnectVersion: number) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as Concept2Connection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
        // Keep a minimal tombstone doc so connVersion stays monotonically increasing across reconnects.
        tx.update(this.connRef(uid), {
          status: 'disconnected',
          tokens: null,
          knownIds: {},
          workouts: 0,
          leaseUntil: 0,
          notBefore: Number.MAX_SAFE_INTEGER,
        });
      }
    });
  }

  private async check(tx: FirebaseFirestore.Transaction, g: SyncGuard): Promise<Concept2Connection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined;
    const c = conn.data() as Concept2Connection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connVersion !== g.connVersion) return null;
    return c;
  }

  async lease(uid: string, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, snap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      const c = snap.data() as Concept2Connection | undefined;
      if (!u || u.deleting || !c || c.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: { ...c, leaseUntil: now + ms } };
    });
  }

  async update(g: SyncGuard, patch: Partial<Concept2Connection>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number) {
    const snap = await this.db.collectionGroup('integrations')
      .where('provider', '==', 'concept2')
      .where('notBefore', '<=', now)
      .limit(limit * 2)
      .get();
    const out: string[] = [];
    for (const d of snap.docs) {
      const c = d.data() as Concept2Connection;
      if (c.status === 'reconnect' || c.status === 'disconnecting' || c.status === 'disconnected' || c.sample || c.leaseUntil > now) continue;
      const uid = d.ref.parent.parent?.id;
      if (uid) out.push(uid);
      if (out.length >= limit) break;
    }
    return out;
  }
}
