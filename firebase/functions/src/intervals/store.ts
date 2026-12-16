/**
 * Where Intervals.icu data lives (docs/INTERVALS.md):
 *   users/{uid}/integrations/intervals    the encrypted access token and sync state (IntervalsConnection)
 *   users/{uid}/plannedWorkouts/icu-...   one planned workout or race as Intervals.icu sent it (provider "intervals")
 *   users/{uid}/intervalsDeliveries/{workoutId}   KROK's record of one workout sent to Intervals.icu (no measurements)
 *   intervalsAttempts/{sha256(state)}     one sign-in in progress (10 minutes, single use)
 * Clients can read none of these (firestore.rules); only Cloud Functions do. Account deletion removes users/{uid}.
 *
 * Every sync write is guarded: dropped when the account is being deleted, its generation changed, or the connection
 * was replaced or is being disconnected (connVersion) while the sync was running.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { PlannedWorkoutDoc, SyncGuard } from '../finalsurge/store.js';
import type { UserDoc } from '../store/types.js';
import { deleteProviderPlans, providerOf } from '../plans/source.js';
import type { IntervalsErrorCode } from './client.js';

export type IntervalsStatus = 'syncing' | 'ok' | 'reconnect' | 'error' | 'disconnecting';
export type IntervalsSyncError = IntervalsErrorCode | 'crypto' | 'internal';

export interface IntervalsConnection {
  provider: 'intervals';
  connVersion: number;
  /** KMS ciphertext of the access token (bound to the uid). Null on the review account's sample. */
  token: string | null;
  athleteId: string;
  scope: string[];
  status: IntervalsStatus;
  errorCode: IntervalsSyncError | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  planned: number;
  /** Calendar days the last complete runs read (YYYY-MM-DD): readFrom from the first import, readTo from the latest run. */
  readFrom: string | null;
  readTo: string | null;
  /** Revoking at Intervals.icu after a disconnect: attempts so far. */
  revokeAttempts?: number;
  sample?: boolean;
  /** Which new workouts are sent (missing on connections made before sending existed: all). */
  send?: SendSettings;
  /** Daily wellness metrics the athlete opted in to send (all off by default). */
  wellness?: WellnessSettings;
  /** Date YYYY-MM-DD -> payload hash for the last 14 days sent to Intervals.icu. */
  wellnessSent?: Record<string, string>;
  /** Last time daily wellness was sent to Intervals.icu, epoch ms. */
  lastWellnessSyncAt?: number | null;
}

export type SendMode = 'all' | 'types';
export interface SendSettings {
  mode: SendMode;
  /** Apple activity names (actName) the person ticked; used when mode is "types". */
  types: string[];
}
export const DEFAULT_SEND: SendSettings = { mode: 'all', types: [] };

export interface WellnessSettings {
  restingHr: boolean;
  hrv: boolean;
  spo2: boolean;
}
export const DEFAULT_WELLNESS: WellnessSettings = { restingHr: false, hrv: false, spo2: false };

/** The scopes KROK asks for, and what each one turns on. */
export const READ_SCOPE = 'CALENDAR:READ';
export const SEND_SCOPE = 'ACTIVITY:WRITE';
export const WELLNESS_SCOPE = 'WELLNESS:WRITE';
const has = (c: Pick<IntervalsConnection, 'scope'>, ...any: string[]) => (c.scope ?? []).some((s) => any.includes(s.toUpperCase()));
/** Reading the calendar was allowed (CALENDAR:WRITE implies read). */
export const canReadPlan = (c: Pick<IntervalsConnection, 'scope'>) => has(c, READ_SCOPE, 'CALENDAR:WRITE');
/** Adding activities was allowed. */
export const canSend = (c: Pick<IntervalsConnection, 'scope'>) => has(c, SEND_SCOPE);
/** Sending daily wellness was allowed. */
export const canSendWellness = (c: Pick<IntervalsConnection, 'scope'>) => has(c, WELLNESS_SCOPE);

/**
 * KROK's record of one workout sent to Intervals.icu. States:
 *   claimed           about to be sent (one at a time per workout)
 *   processed         Intervals.icu created the activity
 *   duplicate         Intervals.icu already had this exact file
 *   already_there     not sent: Intervals.icu already had the session (watch, Strava or another app; or KROK earlier)
 *   failed            Intervals.icu refused the file
 *   delivery_unknown  the file left KROK but no answer came back; never re-sent blindly (the duplicate check runs first)
 */
export type DeliveryState = 'claimed' | 'processed' | 'duplicate' | 'already_there' | 'failed' | 'delivery_unknown';
export interface IcuDelivery {
  workoutId: string;
  connVersion: number;
  /** The Intervals.icu athlete it was sent to: a record for another athlete doesn't count. */
  athleteId: string;
  state: DeliveryState;
  /** Fixed words only ("rejected", "timeout"...). */
  reason: string | null;
  claimedAt: number;
  handedAt: number | null;
  /** Intervals.icu's activity id, when it created one. */
  activityId: string | null;
  updatedAt: number;
}

export type AttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';
export interface ConnectAttempt {
  uid: string;
  /** PKCE verifier: useless without the one-time code and KROK's client secret; deleted with the attempt. */
  verifier: string;
  createdAt: number;
  expiresAt: number;
  status: AttemptStatus;
  /** Fixed words for the app ("denied", "wrong_scope", "try_again"...), never provider text. */
  error: string | null;
}

export const ATTEMPT_MS = 10 * 60_000;

export interface IntervalsStore {
  getConnection(uid: string): Promise<IntervalsConnection | null>;
  createAttempt(stateHash: string, a: ConnectAttempt): Promise<void>;
  /** Marks a pending, unexpired attempt as used and returns it; null for unknown, used or expired ones (replays). */
  takeAttempt(stateHash: string, now: number): Promise<ConnectAttempt | null>;
  finishAttempt(stateHash: string, status: AttemptStatus, error: string | null): Promise<void>;
  getAttempt(stateHash: string): Promise<ConnectAttempt | null>;
  /** Creates or replaces the connection. Plans of a different athlete go; the same athlete's plans and history stay. */
  connect(uid: string, init: { token: string; athleteId: string; scope: string[] }, now: number): Promise<{ guard: SyncGuard } | null>;
  /** Hides the connection at once (status disconnecting, running syncs fenced off) and deletes its plans. False when none. */
  beginDisconnect(uid: string, now: number): Promise<boolean>;
  /** Removes the connection after its token was revoked (or given up on). */
  finishDisconnect(uid: string, connVersion: number): Promise<void>;
  lease(uid: string, now: number, ms: number): Promise<{ guard: SyncGuard; conn: IntervalsConnection } | null>;
  update(g: SyncGuard, patch: Partial<IntervalsConnection>): Promise<boolean>;
  /** Intervals.icu's plans only (removed ones included: callers decide). */
  listPlanned(uid: string, start?: string, end?: string): Promise<PlannedWorkoutDoc[]>;
  writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[]): Promise<boolean>;
  dueConnections(now: number, limit: number): Promise<string[]>;
  /** The connection and a guard for writes, without taking the sync lease (sending runs beside the sync). */
  current(uid: string): Promise<{ guard: SyncGuard; conn: IntervalsConnection } | null>;
  setSendSettings(uid: string, s: SendSettings, now: number): Promise<boolean>;
  setWellnessSettings(uid: string, w: WellnessSettings, now: number): Promise<boolean>;
  getDelivery(uid: string, workoutId: string): Promise<IcuDelivery | null>;
  /**
   * Claims a workout for sending. Claimed when there is no record, the record is for another athlete, its state is in
   * `replace`, or an earlier claim is older than `staleMs`. Null when the guard no longer holds.
   */
  claimDelivery(g: SyncGuard, d: IcuDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number): Promise<{ claimed: true } | { claimed: false; existing: IcuDelivery } | null>;
  updateDelivery(g: SyncGuard, workoutId: string, patch: Partial<IcuDelivery>): Promise<boolean>;
  /** Removes a claim that sent nothing (only while it is still "claimed"). */
  releaseDelivery(g: SyncGuard, workoutId: string): Promise<boolean>;
  /** Newest first, for the Recent workouts list. */
  recentDeliveries(uid: string, limit: number): Promise<IcuDelivery[]>;
}

/** May this record be claimed again? (Pure, shared by both stores.) */
export function claimable(existing: IcuDelivery | null, d: IcuDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number): boolean {
  if (!existing || existing.athleteId !== d.athleteId) return true;
  if (existing.state === 'claimed') return d.claimedAt - existing.claimedAt > staleMs;
  return replace.has(existing.state);
}

const CHUNK = 200;

export class FirestoreIntervalsStore implements IntervalsStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('intervals'); }
  private plans(uid: string) { return this.userRef(uid).collection('plannedWorkouts'); }
  private attempt(h: string) { return this.db.collection('intervalsAttempts').doc(h); }
  private delivery(uid: string, workoutId: string) { return this.userRef(uid).collection('intervalsDeliveries').doc(workoutId); }

  async getConnection(uid: string) {
    const snap = await this.connRef(uid).get();
    return snap.exists ? (snap.data() as IntervalsConnection) : null;
  }

  // deleteAt: Firestore's TTL policy on intervalsAttempts removes old attempts (scripts/tasks/provision.sh).
  async createAttempt(h: string, a: ConnectAttempt) { await this.attempt(h).create({ ...a, deleteAt: new Date(a.expiresAt + 86_400_000) }); }

  async takeAttempt(h: string, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.attempt(h));
      const a = snap.data() as ConnectAttempt | undefined;
      if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
      tx.update(this.attempt(h), { status: 'used' });
      return a;
    });
  }

  async finishAttempt(h: string, status: AttemptStatus, error: string | null) {
    // The verifier is not needed any more.
    await this.attempt(h).update({ status, error, verifier: '' }).catch(() => undefined);
  }

  async getAttempt(h: string) {
    const snap = await this.attempt(h).get();
    return snap.exists ? (snap.data() as ConnectAttempt) : null;
  }

  async connect(uid: string, init: { token: string; athleteId: string; scope: string[] }, now: number) {
    const result = await this.db.runTransaction(async (tx) => {
      const [user, old] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      if (!user.exists || (user.data() as UserDoc).deleting) return null;
      const prev = old.data() as IntervalsConnection | undefined;
      const connVersion = (prev?.connVersion ?? 0) + 1;
      const conn: IntervalsConnection = {
        provider: 'intervals', connVersion, token: init.token, athleteId: init.athleteId, scope: init.scope, status: 'syncing', errorCode: null,
        connectedAt: now, lastSyncAt: null, lastAttemptAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0, planned: 0, readFrom: null, readTo: null,
      };
      const sameAthlete = prev?.athleteId === init.athleteId && prev.status !== 'disconnecting';
      // Signing in again keeps the athlete's choice of workouts and wellness: it must never widen what is sent.
      if (sameAthlete && prev?.send) conn.send = prev.send;
      if (sameAthlete && prev?.wellness) conn.wellness = prev.wellness;
      if (sameAthlete && prev?.wellnessSent) conn.wellnessSent = prev.wellnessSent;
      tx.set(this.connRef(uid), conn);
      return { guard: { uid, generation: (user.data() as UserDoc).generation, connVersion }, sameAthlete };
    });
    if (!result) return null;
    // Another Intervals.icu athlete's plans must never mix with this one's.
    if (!result.sameAthlete) await deleteProviderPlans(this.db, uid, 'intervals');
    return { guard: result.guard };
  }

  async beginDisconnect(uid: string, now: number) {
    const ok = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as IntervalsConnection | undefined;
      if (!c) return false;
      tx.update(this.connRef(uid), { status: 'disconnecting', connVersion: c.connVersion + 1, notBefore: now, leaseUntil: 0, revokeAttempts: 0 });
      return true;
    });
    if (ok) await deleteProviderPlans(this.db, uid, 'intervals');
    return ok;
  }

  async finishDisconnect(uid: string, connVersion: number) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as IntervalsConnection | undefined;
      if (c && c.status === 'disconnecting' && c.connVersion === connVersion) tx.delete(this.connRef(uid));
    });
    // KROK's records of what it sent go with the connection (the workouts stay on Intervals.icu).
    const left = await this.connRef(uid).get();
    if (!left.exists) await this.db.recursiveDelete(this.userRef(uid).collection('intervalsDeliveries'));
  }

  private async check(tx: FirebaseFirestore.Transaction, g: SyncGuard): Promise<IntervalsConnection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined, c = conn.data() as IntervalsConnection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connVersion !== g.connVersion) return null;
    return c;
  }

  async lease(uid: string, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const [user, conn] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined, c = conn.data() as IntervalsConnection | undefined;
      if (!u || u.deleting || !c || c.leaseUntil > now) return null;
      tx.update(this.connRef(uid), { leaseUntil: now + ms });
      return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: { ...c, leaseUntil: now + ms } };
    });
  }

  async update(g: SyncGuard, patch: Partial<IntervalsConnection>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), patch);
      return true;
    });
  }

  async listPlanned(uid: string, start?: string, end?: string) {
    let q: FirebaseFirestore.Query = this.plans(uid);
    if (start) q = q.where('date', '>=', start);
    if (end) q = q.where('date', '<=', end);
    const snap = await q.get();
    return snap.docs.map((d) => d.data() as PlannedWorkoutDoc).filter((d) => providerOf(d) === 'intervals');
  }

  async writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[]) {
    for (let i = 0; i < upserts.length || i === 0; i += CHUNK) {
      const chunk = upserts.slice(i, i + CHUNK);
      const ok = await this.db.runTransaction(async (tx) => {
        if (!(await this.check(tx, g))) return false;
        for (const u of chunk) tx.set(this.plans(g.uid).doc(u.key), u);
        return true;
      });
      if (!ok) return false;
      if (!upserts.length) break;
    }
    return true;
  }

  async dueConnections(now: number, limit: number) {
    const snap = await this.db.collectionGroup('integrations').where('provider', '==', 'intervals').where('notBefore', '<=', now).limit(limit).get();
    const out: string[] = [];
    for (const d of snap.docs) {
      const c = d.data() as IntervalsConnection;
      const uid = d.ref.parent.parent?.id;
      if (uid && c.status !== 'reconnect' && !c.sample && c.leaseUntil <= now) out.push(uid);
    }
    return out;
  }

  async current(uid: string) {
    const [user, conn] = await Promise.all([this.userRef(uid).get(), this.connRef(uid).get()]);
    const u = user.data() as UserDoc | undefined, c = conn.data() as IntervalsConnection | undefined;
    if (!u || u.deleting || !c) return null;
    return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: c };
  }

  async setSendSettings(uid: string, send: SendSettings, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as IntervalsConnection | undefined;
      if (!c || c.status === 'disconnecting') return false;
      tx.update(this.connRef(uid), { send, sendUpdatedAt: now });
      return true;
    });
  }

  async setWellnessSettings(uid: string, wellness: WellnessSettings, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      const c = snap.data() as IntervalsConnection | undefined;
      if (!c || c.status === 'disconnecting') return false;
      tx.update(this.connRef(uid), { wellness, wellnessUpdatedAt: now });
      return true;
    });
  }

  async getDelivery(uid: string, workoutId: string) {
    const snap = await this.delivery(uid, workoutId).get();
    return snap.exists ? (snap.data() as IcuDelivery) : null;
  }

  async claimDelivery(g: SyncGuard, d: IcuDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return null;
      const snap = await tx.get(this.delivery(g.uid, d.workoutId));
      const existing = snap.exists ? (snap.data() as IcuDelivery) : null;
      if (!claimable(existing, d, replace, staleMs)) return { claimed: false as const, existing: existing! };
      tx.set(this.delivery(g.uid, d.workoutId), d);
      return { claimed: true as const };
    });
  }

  async updateDelivery(g: SyncGuard, workoutId: string, patch: Partial<IcuDelivery>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.delivery(g.uid, workoutId), patch);
      return true;
    });
  }

  async recentDeliveries(uid: string, limit: number) {
    const s = await this.userRef(uid).collection('intervalsDeliveries').orderBy('claimedAt', 'desc').limit(limit).get();
    return s.docs.map((d) => d.data() as IcuDelivery);
  }

  async releaseDelivery(g: SyncGuard, workoutId: string) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      const snap = await tx.get(this.delivery(g.uid, workoutId));
      if (!snap.exists || (snap.data() as IcuDelivery).state !== 'claimed') return false;
      tx.delete(this.delivery(g.uid, workoutId));
      return true;
    });
  }
}
