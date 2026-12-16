/**
 * Firestore state for Train xHale workout push (docs/integrations/plans/xhale.md).
 * Tokens stay encrypted under users/{uid}/integrations/xhale and are only decrypted by the xhale SA.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { DeliveryState, SendSettings } from '../intervals/store.js';
import { DEFAULT_SEND } from '../intervals/store.js';

export type { DeliveryState, SendSettings };
export { DEFAULT_SEND };

export interface XhaleGuard {
  uid: string;
  connVersion: number;
}

export type XhaleConnectionStatus = 'ok' | 'reconnect' | 'disconnecting';

export interface XhaleConnection {
  status: XhaleConnectionStatus;
  errorCode: string | null;
  tokens: string | null;
  connVersion: number;
  connectedAt: number;
  updatedAt: number;
  send: SendSettings;
  refreshLeaseUntil?: number;
}

export type XhaleAttemptOutcome = 'pending' | 'processing' | 'ok' | 'cancelled' | 'missing_scope' | 'expired' | 'error';

export interface XhaleAttempt {
  uid: string;
  stateHash: string;
  expiresAt: number;
  expireAt: Date;
  outcome: XhaleAttemptOutcome;
  createdAt: number;
}

export interface XhaleDelivery {
  workoutId: string;
  connVersion: number;
  state: DeliveryState;
  reason: 'rejected' | 'timeout' | null;
  claimedAt: number;
  handedAt: number | null;
  updatedAt: number;
}

export type ClaimRefreshResult =
  | { state: 'claimed' }
  | { state: 'refreshed'; tokens: string }
  | { state: 'busy' }
  | { state: 'gone' };

export type ClaimAttemptResult =
  | { state: 'claimed'; attempt: XhaleAttempt }
  | { state: 'done'; outcome: XhaleAttemptOutcome }
  | { state: 'expired' }
  | { state: 'not_found' };

export interface XhaleStore {
  get(uid: string): Promise<XhaleConnection | null>;
  current(uid: string): Promise<{ guard: XhaleGuard; conn: XhaleConnection } | null>;
  saveConnected(uid: string, encryptedTokens: string, now: number): Promise<XhaleConnection>;
  update(guard: XhaleGuard, patch: Partial<Pick<XhaleConnection, 'status' | 'errorCode' | 'tokens' | 'updatedAt' | 'refreshLeaseUntil'>>, expectedTokens?: string): Promise<boolean>;
  claimRefresh(guard: XhaleGuard, expectedTokens: string, now: number, leaseMs: number): Promise<ClaimRefreshResult>;
  updateSend(uid: string, send: SendSettings, now: number): Promise<boolean>;
  startDisconnect(uid: string, now: number): Promise<{ connVersion: number; tokens: string | null } | null>;
  finishDisconnect(uid: string, connVersion: number): Promise<void>;
  createAttempt(id: string, attempt: XhaleAttempt): Promise<void>;
  getAttempt(id: string): Promise<XhaleAttempt | null>;
  claimAttempt(id: string, checkState: (attempt: XhaleAttempt) => boolean, now: number): Promise<ClaimAttemptResult | { state: 'bad_state' }>;
  finishAttempt(id: string, outcome: Exclude<XhaleAttemptOutcome, 'pending' | 'processing'>): Promise<void>;
  getDelivery(uid: string, workoutId: string): Promise<XhaleDelivery | null>;
  claimDelivery(guard: XhaleGuard, record: XhaleDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number): Promise<{ claimed: true } | { claimed: false; existing: XhaleDelivery } | null>;
  updateDelivery(guard: XhaleGuard, workoutId: string, patch: Partial<XhaleDelivery>): Promise<boolean>;
  releaseDelivery(guard: XhaleGuard, workoutId: string): Promise<boolean>;
  recentDeliveries(uid: string, limit: number): Promise<XhaleDelivery[]>;
  deleteDeliveries(uid: string): Promise<void>;
}

export function createFirestoreXhaleStore(db: Firestore): XhaleStore {
  const connDoc = (uid: string) => db.collection('users').doc(uid).collection('integrations').doc('xhale');
  const deliveries = (uid: string) => db.collection('users').doc(uid).collection('xhaleDeliveries');
  const attempts = () => db.collection('xhaleAttempts');

  return {
    async get(uid) {
      const snap = await connDoc(uid).get();
      return snap.exists ? (snap.data() as XhaleConnection) : null;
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
        const prev = snap.exists ? (snap.data() as XhaleConnection) : null;
        const conn: XhaleConnection = {
          status: 'ok',
          errorCode: null,
          tokens: encryptedTokens,
          connVersion: (prev?.connVersion ?? 0) + 1,
          connectedAt: prev?.status === 'ok' || prev?.status === 'reconnect' ? prev.connectedAt : now,
          updatedAt: now,
          send: prev?.send ?? DEFAULT_SEND,
          refreshLeaseUntil: 0,
        };
        tx.set(ref, conn);
        return conn;
      });
    },

    async update(guard, patch, expectedTokens) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(guard.uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as XhaleConnection;
        if (cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return false;
        if (expectedTokens !== undefined && cur.tokens !== expectedTokens) return false;
        tx.update(ref, patch);
        return true;
      });
    },

    async claimRefresh(guard, expectedTokens, now, leaseMs) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(guard.uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return { state: 'gone' as const };
        const cur = snap.data() as XhaleConnection;
        if (cur.connVersion !== guard.connVersion || cur.status === 'disconnecting' || cur.status === 'reconnect' || !cur.tokens) {
          return { state: 'gone' as const };
        }
        if (cur.tokens !== expectedTokens) {
          return { state: 'refreshed' as const, tokens: cur.tokens };
        }
        if ((cur.refreshLeaseUntil ?? 0) > now) {
          return { state: 'busy' as const };
        }
        tx.update(ref, { refreshLeaseUntil: now + leaseMs });
        return { state: 'claimed' as const };
      });
    },

    async updateSend(uid, send, now) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as XhaleConnection;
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
        const cur = snap.data() as XhaleConnection;
        const nextVersion = cur.connVersion + 1;
        tx.update(ref, { status: 'disconnecting', tokens: null, errorCode: null, connVersion: nextVersion, refreshLeaseUntil: 0, updatedAt: now });
        return { connVersion: nextVersion, tokens: cur.tokens };
      });
    },

    async finishDisconnect(uid, connVersion) {
      await db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const cur = snap.data() as XhaleConnection;
        if (cur.connVersion !== connVersion) return;
        tx.delete(ref);
      });
    },

    async createAttempt(id, attempt) {
      await attempts().doc(id).set(attempt);
    },

    async getAttempt(id) {
      const snap = await attempts().doc(id).get();
      return snap.exists ? (snap.data() as XhaleAttempt) : null;
    },

    async claimAttempt(id, checkState, now) {
      return db.runTransaction(async (tx) => {
        const ref = attempts().doc(id);
        const snap = await tx.get(ref);
        if (!snap.exists) return { state: 'not_found' as const };
        const attempt = snap.data() as XhaleAttempt;
        if (!checkState(attempt)) return { state: 'bad_state' as const };
        if (attempt.outcome !== 'pending') return { state: 'done' as const, outcome: attempt.outcome };
        if (now > attempt.expiresAt) {
          tx.update(ref, { outcome: 'expired' });
          return { state: 'expired' as const };
        }
        tx.update(ref, { outcome: 'processing' });
        return { state: 'claimed' as const, attempt };
      });
    },

    async finishAttempt(id, outcome) {
      await db.runTransaction(async (tx) => {
        const ref = attempts().doc(id);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const cur = snap.data() as XhaleAttempt;
        if (cur.outcome !== 'pending' && cur.outcome !== 'processing') return;
        tx.update(ref, { outcome });
      });
    },

    async getDelivery(uid, workoutId) {
      const snap = await deliveries(uid).doc(workoutId).get();
      return snap.exists ? (snap.data() as XhaleDelivery) : null;
    },

    async claimDelivery(guard, record, replace, staleMs) {
      return db.runTransaction(async (tx) => {
        const cSnap = await tx.get(connDoc(guard.uid));
        if (!cSnap.exists) return null;
        const cur = cSnap.data() as XhaleConnection;
        if (cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return null;

        const dRef = deliveries(guard.uid).doc(record.workoutId);
        const dSnap = await tx.get(dRef);
        if (dSnap.exists) {
          const existing = dSnap.data() as XhaleDelivery;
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
        const cur = cSnap.data() as XhaleConnection;
        if (cur.connVersion !== guard.connVersion) return false;
        tx.set(deliveries(guard.uid).doc(workoutId), patch, { merge: true });
        return true;
      });
    },

    async releaseDelivery(guard, workoutId) {
      return db.runTransaction(async (tx) => {
        const cSnap = await tx.get(connDoc(guard.uid));
        if (!cSnap.exists) return false;
        const cur = cSnap.data() as XhaleConnection;
        if (cur.connVersion !== guard.connVersion) return false;
        tx.delete(deliveries(guard.uid).doc(workoutId));
        return true;
      });
    },

    async recentDeliveries(uid, limit) {
      const snap = await deliveries(uid).orderBy('updatedAt', 'desc').limit(limit).get();
      return snap.docs.map((d) => d.data() as XhaleDelivery);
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
