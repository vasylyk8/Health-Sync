/**
 * Firestore store for Xert push connections, OAuth sign-in attempts, and workout deliveries.
 * Encrypted tokens use KMS key `xert-token` (purpose `krok-xert`, bound to uid); only `krok-xert-push` can decrypt them.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { DeliveryState, SendSettings } from '../intervals/store.js';
import { DEFAULT_SEND } from '../intervals/store.js';

export type { DeliveryState, SendSettings };
export { DEFAULT_SEND };

export interface XertGuard {
  uid: string;
  connVersion: number;
}

export type XertConnectionStatus = 'ok' | 'reconnect' | 'disconnecting';

export interface XertConnection {
  status: XertConnectionStatus;
  errorCode: string | null;
  tokens: string | null;
  connVersion: number;
  connectedAt: number;
  updatedAt: number;
  send: SendSettings;
}

export interface XertAttempt {
  uid: string;
  stateHash: string;
  expiresAt: number;
  expireAt: Date;
  outcome: 'pending' | 'ok' | 'cancelled' | 'expired' | 'error';
  createdAt: number;
}

export interface XertDelivery {
  workoutId: string;
  connVersion: number;
  state: DeliveryState;
  reason: string | null;
  claimedAt: number;
  handedAt: number | null;
  activityPath: string | null;
  updatedAt: number;
}

export interface XertStore {
  get(uid: string): Promise<XertConnection | null>;
  current(uid: string): Promise<{ guard: XertGuard; conn: XertConnection } | null>;
  saveConnected(uid: string, encryptedTokens: string, now: number): Promise<XertConnection>;
  update(guard: XertGuard, patch: Partial<Pick<XertConnection, 'status' | 'errorCode' | 'tokens' | 'updatedAt'>>): Promise<boolean>;
  updateSend(uid: string, send: SendSettings, now: number): Promise<boolean>;
  startDisconnect(uid: string, now: number): Promise<{ connVersion: number; tokens: string | null } | null>;
  finishDisconnect(uid: string, connVersion: number): Promise<void>;
  createAttempt(id: string, attempt: XertAttempt): Promise<void>;
  getAttempt(id: string): Promise<XertAttempt | null>;
  finishAttempt(id: string, outcome: XertAttempt['outcome']): Promise<void>;
  getDelivery(uid: string, workoutId: string): Promise<XertDelivery | null>;
  claimDelivery(guard: XertGuard, record: XertDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number): Promise<{ claimed: true } | { claimed: false; existing: XertDelivery } | null>;
  updateDelivery(guard: XertGuard, workoutId: string, patch: Partial<XertDelivery>): Promise<boolean>;
  releaseDelivery(guard: XertGuard, workoutId: string): Promise<boolean>;
  recentDeliveries(uid: string, limit: number): Promise<XertDelivery[]>;
  deleteDeliveries(uid: string): Promise<void>;
}

export function createFirestoreXertStore(db: Firestore): XertStore {
  const connDoc = (uid: string) => db.collection('users').doc(uid).collection('integrations').doc('xert');
  const deliveries = (uid: string) => db.collection('users').doc(uid).collection('xertDeliveries');
  const attempts = () => db.collection('xertAttempts');

  return {
    async get(uid) {
      const snap = await connDoc(uid).get();
      return snap.exists ? (snap.data() as XertConnection) : null;
    },

    async current(uid) {
      const conn = await this.get(uid);
      if (!conn) return null;
      return { guard: { uid, connVersion: conn.connVersion }, conn };
    },

    async saveConnected(uid, encryptedTokens, now) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        const prev = snap.exists ? (snap.data() as XertConnection) : null;
        const conn: XertConnection = {
          status: 'ok',
          errorCode: null,
          tokens: encryptedTokens,
          connVersion: (prev?.connVersion ?? 0) + 1,
          connectedAt: prev?.status === 'ok' || prev?.status === 'reconnect' ? prev.connectedAt : now,
          updatedAt: now,
          send: prev?.send ?? DEFAULT_SEND,
        };
        tx.set(ref, conn);
        return conn;
      });
    },

    async update(guard, patch) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(guard.uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as XertConnection;
        if (cur.connVersion !== guard.connVersion) return false;
        tx.update(ref, patch);
        return true;
      });
    },

    async updateSend(uid, send, now) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as XertConnection;
        if (cur.status === 'disconnecting') return false;
        tx.update(ref, { send, updatedAt: now });
        return true;
      });
    },

    async startDisconnect(uid, now) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const cur = snap.data() as XertConnection;
        const nextVersion = cur.connVersion + 1;
        tx.update(ref, { status: 'disconnecting', tokens: null, errorCode: null, connVersion: nextVersion, updatedAt: now });
        return { connVersion: nextVersion, tokens: cur.tokens };
      });
    },

    async finishDisconnect(uid, connVersion) {
      await db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const cur = snap.data() as XertConnection;
        if (cur.connVersion !== connVersion) return;
        tx.delete(ref);
      });
    },

    async createAttempt(id, attempt) {
      await attempts().doc(id).set(attempt);
    },

    async getAttempt(id) {
      const snap = await attempts().doc(id).get();
      return snap.exists ? (snap.data() as XertAttempt) : null;
    },

    async finishAttempt(id, outcome) {
      await attempts().doc(id).set({ outcome }, { merge: true });
    },

    async getDelivery(uid, workoutId) {
      const snap = await deliveries(uid).doc(workoutId).get();
      return snap.exists ? (snap.data() as XertDelivery) : null;
    },

    async claimDelivery(guard, record, replace, staleMs) {
      return db.runTransaction(async (tx) => {
        const cSnap = await tx.get(connDoc(guard.uid));
        if (!cSnap.exists) return null;
        const cur = cSnap.data() as XertConnection;
        if (cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return null;

        const dRef = deliveries(guard.uid).doc(record.workoutId);
        const dSnap = await tx.get(dRef);
        if (dSnap.exists) {
          const existing = dSnap.data() as XertDelivery;
          const stale = existing.state === 'claimed' && record.claimedAt - existing.claimedAt > staleMs;
          if (!stale && !replace.has(existing.state)) {
            return { claimed: false as const, existing };
          }
        }
        tx.set(dRef, record);
        return { claimed: true as const };
      });
    },

    async updateDelivery(guard, workoutId, patch) {
      return db.runTransaction(async (tx) => {
        const cSnap = await tx.get(connDoc(guard.uid));
        if (!cSnap.exists) return false;
        const cur = cSnap.data() as XertConnection;
        if (cur.connVersion !== guard.connVersion) return false;
        tx.set(deliveries(guard.uid).doc(workoutId), patch, { merge: true });
        return true;
      });
    },

    async releaseDelivery(guard, workoutId) {
      return db.runTransaction(async (tx) => {
        const cSnap = await tx.get(connDoc(guard.uid));
        if (!cSnap.exists) return false;
        const cur = cSnap.data() as XertConnection;
        if (cur.connVersion !== guard.connVersion) return false;
        tx.delete(deliveries(guard.uid).doc(workoutId));
        return true;
      });
    },

    async recentDeliveries(uid, limit) {
      const snap = await deliveries(uid).orderBy('updatedAt', 'desc').limit(limit).get();
      return snap.docs.map((d) => d.data() as XertDelivery);
    },

    async deleteDeliveries(uid) {
      const snap = await deliveries(uid).limit(400).get();
      if (snap.empty) return;
      const batch = db.batch();
      for (const doc of snap.docs) batch.delete(doc.ref);
      await batch.commit();
      if (snap.size === 400) await this.deleteDeliveries(uid);
    },
  };
}
