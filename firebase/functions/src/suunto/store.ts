import { Firestore } from 'firebase-admin/firestore';
import type { SuuntoAttempt, SuuntoAttemptStatus, SuuntoConnection, SyncGuard } from './types.js';

interface UserDoc {
  generation: number;
  deleting?: boolean;
}

export interface SuuntoStore {
  userExists(uid: string): Promise<boolean>;
  createAttempt(a: SuuntoAttempt): Promise<void>;
  takeAttempt(hash: string, now: number): Promise<SuuntoAttempt | null>;
  finishAttempt(hash: string, status: SuuntoAttemptStatus, error: string | null): Promise<void>;
  getAttempt(hash: string): Promise<SuuntoAttempt | null>;
  connect(uid: string, init: {
    providerUserId: string | null;
    tokens: string;
    scope: string;
  }, now: number): Promise<{ guard: SyncGuard; prevVersion: number } | null>;
  getConnection(uid: string): Promise<SuuntoConnection | null>;
  beginDisconnect(uid: string, now: number): Promise<{ oldVersion: number; disconnectVersion: number; hasTokens: boolean } | null>;
  updateDisconnecting(uid: string, disconnectVersion: number, patch: Partial<Pick<SuuntoConnection, 'tokens' | 'revokeAttempts'>>): Promise<void>;
  finishDisconnect(uid: string, disconnectVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: SyncGuard; conn: SuuntoConnection } | null>;
  update(g: SyncGuard, patch: Partial<SuuntoConnection>): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
  findUidByProviderUserId(providerUserId: string): Promise<string | null>;
}

export class FirestoreSuuntoStore implements SuuntoStore {
  constructor(private readonly db: Firestore) {}
  private userRef = (uid: string) => this.db.collection('users').doc(uid);
  private connRef = (uid: string) => this.userRef(uid).collection('integrations').doc('suunto');
  private attemptRef = (hash: string) => this.db.collection('suuntoAttempts').doc(hash);

  async userExists(uid: string): Promise<boolean> {
    const u = (await this.userRef(uid).get()).data() as UserDoc | undefined;
    return !!u && !u.deleting;
  }

  async createAttempt(a: SuuntoAttempt): Promise<void> {
    await this.attemptRef(a.hash).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) });
  }

  async takeAttempt(hash: string, now: number): Promise<SuuntoAttempt | null> {
    return this.db.runTransaction(async (tx) => {
      const ref = this.attemptRef(hash);
      const snap = await tx.get(ref);
      const a = snap.data() as SuuntoAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(ref, { status: 'used' });
      return a;
    });
  }

  async finishAttempt(hash: string, status: SuuntoAttemptStatus, error: string | null): Promise<void> {
    await this.attemptRef(hash).update({ status, error }).catch(() => undefined);
  }

  async getAttempt(hash: string): Promise<SuuntoAttempt | null> {
    const snap = await this.attemptRef(hash).get();
    return snap.exists ? (snap.data() as SuuntoAttempt) : null;
  }

  async getConnection(uid: string): Promise<SuuntoConnection | null> {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as SuuntoConnection) : null;
  }

  async connect(uid: string, init: {
    providerUserId: string | null;
    tokens: string;
    scope: string;
  }, now: number) {
    return this.db.runTransaction(async (tx) => {
      const user = await tx.get(this.userRef(uid));
      if (!user.exists || (user.data() as UserDoc).deleting) return null;
      const existing = await tx.get(this.connRef(uid));
      const prev = existing.exists ? (existing.data() as SuuntoConnection) : null;
      const prevVersion = prev?.connVersion ?? 0;
      const connVersion = prevVersion + 1;
      const conn: SuuntoConnection = {
        provider: 'suunto',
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
        fitWorkoutIds: {},
      };
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: (user.data() as UserDoc).generation, connVersion }, prevVersion };
    });
  }

  async beginDisconnect(uid: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as SuuntoConnection | undefined;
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
        fitWorkoutIds: {},
        workouts: 0,
        days: 0,
        notBefore: now,
        leaseUntil: 0,
        revokeAttempts: 0,
      });
      return { oldVersion, disconnectVersion, hasTokens };
    });
  }

  async updateDisconnecting(uid: string, disconnectVersion: number, patch: Partial<Pick<SuuntoConnection, 'tokens' | 'revokeAttempts'>>) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as SuuntoConnection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
        tx.update(this.connRef(uid), patch);
      }
    });
  }

  async finishDisconnect(uid: string, disconnectVersion: number) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as SuuntoConnection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
        tx.update(this.connRef(uid), {
          status: 'disconnected',
          providerUserId: null,
          tokens: null,
          knownWorkoutIds: {},
          fitWorkoutIds: {},
          workouts: 0,
          days: 0,
          leaseUntil: 0,
          notBefore: Number.MAX_SAFE_INTEGER,
        });
      }
    });
  }

  private async check(tx: FirebaseFirestore.Transaction, g: SyncGuard): Promise<SuuntoConnection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined;
    const c = conn.data() as SuuntoConnection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connVersion !== g.connVersion) return null;
    return c;
  }

  async lease(uid: string, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, snap] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      const c = snap.data() as SuuntoConnection | undefined;
      if (!u || u.deleting || !c || c.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: { ...c, leaseUntil: now + ms } };
    });
  }

  async update(g: SyncGuard, patch: Partial<SuuntoConnection>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async dueConnections(now: number, limit: number) {
    const snap = await this.db.collectionGroup('integrations')
      .where('provider', '==', 'suunto')
      .where('notBefore', '<=', now)
      .limit(limit * 2)
      .get();
    const out: string[] = [];
    for (const d of snap.docs) {
      const c = d.data() as SuuntoConnection;
      if (c.status === 'reconnect' || c.status === 'disconnecting' || c.status === 'disconnected' || c.sample || c.leaseUntil > now) continue;
      const uid = d.ref.parent.parent?.id;
      if (uid) out.push(uid);
      if (out.length >= limit) break;
    }
    return out;
  }

  async findUidByProviderUserId(providerUserId: string) {
    const snap = await this.db.collectionGroup('integrations')
      .where('provider', '==', 'suunto')
      .where('providerUserId', '==', providerUserId)
      .limit(2)
      .get();
    for (const d of snap.docs) {
      const c = d.data() as SuuntoConnection;
      if (c.status === 'disconnected' || c.status === 'disconnecting' || c.sample) continue;
      const uid = d.ref.parent.parent?.id;
      if (uid) return uid;
    }
    return null;
  }
}
