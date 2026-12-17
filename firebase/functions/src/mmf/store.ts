/**
 * Firestore state for MapMyFitness workout push (docs/integrations/plans/mapmyfitness.md).
 * Encrypted tokens + userId live under users/{uid}/integrations/mmf and are decryptable only by krok-mmf-push.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { DeliveryState, SendSettings } from '../intervals/store.js';
import { DEFAULT_SEND } from '../intervals/store.js';

export type { DeliveryState, SendSettings };
export { DEFAULT_SEND };

export interface MmfGuard {
  uid: string;
  connVersion: number;
}

export type MmfConnectionStatus = 'ok' | 'reconnect' | 'disconnecting';

export interface MmfConnection {
  status: MmfConnectionStatus;
  errorCode: string | null;
  tokens: string | null;
  connVersion: number;
  connectedAt: number;
  updatedAt: number;
  send: SendSettings;
  refreshLeaseUntil?: number;
}

export type MmfAttemptOutcome = 'pending' | 'processing' | 'ok' | 'cancelled' | 'expired' | 'error';

export interface MmfAttempt {
  uid: string;
  stateHash: string;
  expiresAt: number;
  expireAt: Date;
  outcome: MmfAttemptOutcome;
  createdAt: number;
}

export interface MmfDelivery {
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
  | { state: 'reconnect' }
  | { state: 'busy' }
  | { state: 'gone' };

export type ClaimAttemptResult =
  | { state: 'claimed'; attempt: MmfAttempt }
  | { state: 'done'; outcome: MmfAttemptOutcome }
  | { state: 'expired' }
  | { state: 'not_found' };

export interface MmfStore {
  get(uid: string): Promise<MmfConnection | null>;
  current(uid: string): Promise<{ guard: MmfGuard; conn: MmfConnection } | null>;
  saveConnected(uid: string, encryptedTokens: string, now: number): Promise<MmfConnection>;
  update(guard: MmfGuard, patch: Partial<Pick<MmfConnection, 'status' | 'errorCode' | 'tokens' | 'updatedAt' | 'refreshLeaseUntil'>>, expectedTokens?: string): Promise<boolean>;
  claimRefresh(guard: MmfGuard, expectedTokens: string, now: number, leaseMs: number): Promise<ClaimRefreshResult>;
  updateSend(uid: string, send: SendSettings, now: number): Promise<boolean>;
  startDisconnect(uid: string, now: number): Promise<{ connVersion: number; tokens: string | null } | null>;
  finishDisconnect(uid: string, connVersion: number): Promise<void>;
  createAttempt(id: string, attempt: MmfAttempt): Promise<void>;
  getAttempt(id: string): Promise<MmfAttempt | null>;
  claimAttempt(id: string, checkState: (attempt: MmfAttempt) => boolean, now: number): Promise<ClaimAttemptResult | { state: 'bad_state' }>;
  finishAttempt(id: string, outcome: Exclude<MmfAttemptOutcome, 'pending' | 'processing'>): Promise<void>;
  getDelivery(uid: string, workoutId: string): Promise<MmfDelivery | null>;
  claimDelivery(guard: MmfGuard, record: MmfDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number): Promise<{ claimed: true; replaced?: MmfDelivery } | { claimed: false; existing: MmfDelivery } | null>;
  updateDelivery(guard: MmfGuard, workoutId: string, patch: Partial<MmfDelivery>): Promise<boolean>;
  releaseDelivery(guard: MmfGuard, workoutId: string): Promise<boolean>;
  restoreDelivery(guard: MmfGuard, expectedClaimedAt: number, prior: MmfDelivery): Promise<boolean>;
  recentDeliveries(uid: string, limit: number): Promise<MmfDelivery[]>;
  deleteDeliveries(uid: string): Promise<void>;
}

export function createFirestoreMmfStore(db: Firestore): MmfStore {
  const connDoc = (uid: string) => db.collection('users').doc(uid).collection('integrations').doc('mmf');
  const deliveries = (uid: string) => db.collection('users').doc(uid).collection('mmfDeliveries');
  const attempts = () => db.collection('mmfAttempts');

  return {
    async get(uid) {
      const snap = await connDoc(uid).get();
      return snap.exists ? (snap.data() as MmfConnection) : null;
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
        const prev = snap.exists ? (snap.data() as MmfConnection) : null;
        const conn: MmfConnection = {
          status: 'ok',
          errorCode: null,
          tokens: encryptedTokens,
          connVersion: (prev?.connVersion ?? 0) + 1,
          connectedAt: prev && prev.status !== 'disconnecting' ? prev.connectedAt : now,
          updatedAt: now,
          send: prev && prev.status !== 'disconnecting' ? prev.send : DEFAULT_SEND,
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
        const cur = snap.data() as MmfConnection;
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
        const cur = snap.data() as MmfConnection;
        if (cur.connVersion !== guard.connVersion || cur.status === 'disconnecting' || !cur.tokens) {
          return { state: 'gone' as const };
        }
        if (cur.status === 'reconnect') {
          return { state: 'reconnect' as const };
        }
        if (cur.tokens !== expectedTokens) {
          return { state: 'refreshed' as const, tokens: cur.tokens };
        }
        if ((cur.refreshLeaseUntil ?? 0) > now) {
          return { state: 'busy' as const };
        }
        tx.update(ref, { refreshLeaseUntil: now + leaseMs, updatedAt: now });
        return { state: 'claimed' as const };
      });
    },

    async updateSend(uid, send, now) {
      return db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as MmfConnection;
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
        const cur = snap.data() as MmfConnection;
        const connVersion = cur.connVersion + 1;
        tx.update(ref, { status: 'disconnecting', tokens: null, refreshLeaseUntil: 0, connVersion, updatedAt: now });
        return { connVersion, tokens: cur.tokens };
      });
    },

    async finishDisconnect(uid, connVersion) {
      await db.runTransaction(async (tx) => {
        const ref = connDoc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const cur = snap.data() as MmfConnection;
        if (cur.connVersion !== connVersion || cur.status !== 'disconnecting') return;
        tx.delete(ref);
      });
    },

    async createAttempt(id, attempt) {
      await attempts().doc(id).set(attempt);
    },

    async getAttempt(id) {
      const snap = await attempts().doc(id).get();
      return snap.exists ? (snap.data() as MmfAttempt) : null;
    },

    async claimAttempt(id, checkState, now) {
      return db.runTransaction(async (tx) => {
        const ref = attempts().doc(id);
        const snap = await tx.get(ref);
        if (!snap.exists) return { state: 'not_found' as const };
        const attempt = snap.data() as MmfAttempt;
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
        const cur = snap.data() as MmfAttempt;
        if (cur.outcome === 'pending' || cur.outcome === 'processing') {
          tx.update(ref, { outcome });
        }
      });
    },

    async getDelivery(uid, workoutId) {
      const snap = await deliveries(uid).doc(workoutId).get();
      return snap.exists ? (snap.data() as MmfDelivery) : null;
    },

    async claimDelivery(guard, record, replace, staleMs) {
      return db.runTransaction(async (tx) => {
        const connRef = connDoc(guard.uid);
        const connSnap = await tx.get(connRef);
        if (!connSnap.exists) return null;
        const cur = connSnap.data() as MmfConnection;
        if (cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return null;

        const ref = deliveries(guard.uid).doc(record.workoutId);
        const snap = await tx.get(ref);
        let replaced: MmfDelivery | undefined;
        if (snap.exists) {
          const existing = snap.data() as MmfDelivery;
          const stale = existing.state === 'claimed' && record.claimedAt - existing.claimedAt > staleMs;
          if (!stale && !replace.has(existing.state)) {
            return { claimed: false as const, existing };
          }
          replaced = existing;
        }
        tx.set(ref, record);
        return replaced ? { claimed: true as const, replaced } : { claimed: true as const };
      });
    },

    async updateDelivery(guard, workoutId, patch) {
      return db.runTransaction(async (tx) => {
        const ref = deliveries(guard.uid).doc(workoutId);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as MmfDelivery;
        if (cur.connVersion !== guard.connVersion) return false;
        tx.update(ref, patch);
        return true;
      });
    },

    async releaseDelivery(guard, workoutId) {
      return db.runTransaction(async (tx) => {
        const ref = deliveries(guard.uid).doc(workoutId);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as MmfDelivery;
        if (cur.connVersion !== guard.connVersion || cur.state !== 'claimed') return false;
        tx.delete(ref);
        return true;
      });
    },

    async restoreDelivery(guard, expectedClaimedAt, prior) {
      return db.runTransaction(async (tx) => {
        const ref = deliveries(guard.uid).doc(prior.workoutId);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const cur = snap.data() as MmfDelivery;
        if (cur.connVersion !== guard.connVersion || cur.state !== 'claimed' || cur.claimedAt !== expectedClaimedAt) return false;
        tx.set(ref, prior);
        return true;
      });
    },

    async recentDeliveries(uid, limit) {
      const snaps = await deliveries(uid).orderBy('updatedAt', 'desc').limit(limit).get();
      return snaps.docs.map((d) => d.data() as MmfDelivery);
    },

    async deleteDeliveries(uid) {
      while (true) {
        const snap = await deliveries(uid).limit(400).get();
        if (snap.empty) break;
        const batch = db.batch();
        for (const doc of snap.docs) batch.delete(doc.ref);
        await batch.commit();
      }
    },
  };
}
