/**
 * Where the Strava push keeps its state (docs/STRAVA.md). Everything per user sits under users/{uid}, so account
 * deletion (recursiveDelete in purgeUserData) removes it; the phone cannot read any of it (firestore.rules).
 *
 *   users/{uid}/integrations/strava          the connection: encrypted tokens, settings, status (StravaConnection)
 *   users/{uid}/stravaDeliveries/{workoutId} one workout's delivery to Strava (Delivery)
 *   stravaOAuthStates/{sha256(state)}        a pending connect, single use, 10 minutes (expireAt TTL; purge removes by uid)
 *
 * KROK keeps no Strava activity id and no athlete data, except a one-way hash of the athlete id (athleteKey) so it can
 * recognise Strava's notice that the athlete removed KROK (deauth.ts). The upload id Strava returns is kept only while KROK checks the
 * upload, and at most 7 days (Strava API Policy §6.2); Strava's error text is never stored, only KROK's enum.
 */
import { createHash } from 'node:crypto';
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { UserDoc } from '../store/types.js';

export type ConnStatus = 'ok' | 'reconnect';
export type PushMode = 'all' | 'types';

export interface StravaSettings {
  mode: PushMode;
  /** Apple activity names (as the phone sends them in actName) the user ticked; used when mode is "types". */
  types: string[];
  /** Adds the "KROK: …" line to each description (on unless the person turns it off). */
  krokLine: boolean;
}

export const DEFAULT_SETTINGS: StravaSettings = { mode: 'all', types: [], krokLine: true };

export interface StravaConnection {
  provider: 'strava';
  /** Bumped on every connect and disconnect; queued work for an older generation is dropped. */
  connGen: number;
  /** KMS ciphertext of {"a": access token, "r": refresh token, "x": expiry ms}. */
  tokens: string;
  status: ConnStatus;
  /** Only workouts that end after this are pushed (no backfill). */
  connectedAt: number;
  settings: StravaSettings;
  /** sha256 of the Strava athlete id (athleteKeyOf); absent on connections made before it was kept. */
  athleteKey?: string;
  /** A token refresh in progress holds this lease (Strava rotates refresh tokens: two refreshes would lose one). */
  refreshLeaseUntil: number;
  updatedAt: number;
}

export type DeliveryState =
  | 'claimed'           // KROK is about to send it
  | 'posted'            // Strava has it and is processing it
  | 'processed'         // on Strava
  | 'duplicate'         // Strava already had this workout
  | 'failed'            // Strava refused it, or it was deleted on Strava before processing finished
  | 'delivery_unknown'  // sent, but the answer was lost: never re-sent automatically ("Check Strava")
  | 'handed';           // handed to Strava; Strava's answer was forgotten after 7 days (KROK's own record only)

export type FailReason = 'rejected' | 'deleted' | 'timeout';

export interface Delivery {
  workoutId: string;
  connGen: number;
  state: DeliveryState;
  reason: FailReason | null;
  claimedAt: number;
  /** When KROK handed the file to Strava (KROK's own record). */
  handedAt: number | null;
  updatedAt: number;
  /** Strava's upload id while checking it; removed once final, and after 7 days at the latest. */
  upload: { id: string; at: number } | null;
  /** When the daily clean-up looks at it next (unfinished: a day after the claim; Strava's answer: 7 days after hand-over). */
  tidyAt?: number | null;
}

export const FINAL_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'failed', 'delivery_unknown', 'handed']);
export const UPLOAD_ID_MAX_MS = 7 * 86_400_000;
export const STATE_TTL_MS = 10 * 60_000;
/**
 * "Recent workouts" on the phone: how far back it lists workouts the person can sync by hand, and at most how many.
 * Sent with the status (app 1.2.5+ reads them), and the server refuses a hand-picked workout older than RECENT_DAYS, so
 * changing them here needs no app build.
 */
export const RECENT_DAYS = 365;
export const RECENT_MAX = 200;
/** A claim older than this with no answer is treated as lost (the function that made it stopped). */
export const CLAIM_STALE_MS = 10 * 60_000;

export interface OAuthState { uid: string; userGen: number; expireAt: number }

export const stateKey = (state: string) => createHash('sha256').update(state).digest('hex');
/** The stored form of a Strava athlete id: enough to match a deauthorization notice, not to look anyone up on Strava. */
export const athleteKeyOf = (athleteId: string) => createHash('sha256').update(`krok-strava-athlete:${athleteId}`).digest('hex');

export interface ConnGuard { uid: string; generation: number; connGen: number }

export interface StravaStore {
  getConnection(uid: string): Promise<StravaConnection | null>;
  /** Connections counted against Strava's athlete cap. */
  countConnected(): Promise<number>;
  putState(key: string, s: OAuthState): Promise<void>;
  /** Reads and deletes a state in one step: a second use finds nothing. */
  takeState(key: string): Promise<OAuthState | null>;
  /** Creates or replaces the connection. Null when the account is missing, being deleted, or its generation changed. */
  connect(uid: string, userGen: number, tokens: string, now: number, athleteKey?: string | null): Promise<ConnGuard | null>;
  /**
   * Users whose connection may belong to this athlete: the ones stored with this athleteKey, or, when there are none,
   * every connection made before athlete keys were kept (they are checked one by one).
   */
  usersForAthlete(athleteKey: string): Promise<string[]>;
  /** Removes the connection only if it is still this one (connGen); true when it was removed. */
  removeIf(uid: string, connGen: number): Promise<boolean>;
  /** Removes the connection; returns the token ciphertext it held (to revoke) or null. */
  disconnect(uid: string): Promise<string | null>;
  setSettings(uid: string, s: StravaSettings, now: number): Promise<boolean>;
  setStatus(g: ConnGuard, status: ConnStatus): Promise<boolean>;
  /** Takes the refresh lease when free and the guard still matches. */
  leaseRefresh(g: ConnGuard, now: number, ms: number): Promise<StravaConnection | null>;
  /** Stores rotated tokens and frees the lease, if the guard still matches. */
  saveTokens(g: ConnGuard, tokens: string): Promise<boolean>;
  releaseLease(g: ConnGuard): Promise<void>;
  getDelivery(uid: string, workoutId: string): Promise<Delivery | null>;
  /**
   * Claims a workout for sending. Returns the existing delivery instead when one exists (sent, or being sent), so two
   * phones or a retried call never send twice. A claim left by a stopped function becomes delivery_unknown.
   * `replace` ("Sync again"): an existing delivery in one of these states is replaced by a new claim.
   */
  claim(g: ConnGuard, workoutId: string, now: number, replace?: ReadonlySet<DeliveryState>): Promise<{ claimed: true } | { claimed: false; existing: Delivery } | null>;
  /** Guarded update of a delivery (the connection generation must still match). */
  updateDelivery(g: ConnGuard, workoutId: string, patch: Partial<Delivery>): Promise<boolean>;
  /** Removes a claim that was never sent (so the phone may try again). */
  releaseClaim(g: ConnGuard, workoutId: string): Promise<void>;
  recentDeliveries(uid: string, limit: number): Promise<Delivery[]>;
  /** Deliveries whose tidyAt has passed (the daily clean-up). */
  dueForTidy(now: number, limit: number): Promise<{ uid: string; delivery: Delivery }[]>;
  /** Removes pending connect states of a user (account deletion). */
  deleteStates(uid: string): Promise<void>;
}

export class FirestoreStravaStore implements StravaStore {
  constructor(private readonly db: Firestore) {}

  private userRef(uid: string) { return this.db.collection('users').doc(uid); }
  private connRef(uid: string) { return this.userRef(uid).collection('integrations').doc('strava'); }
  private delRef(uid: string, wid: string) { return this.userRef(uid).collection('stravaDeliveries').doc(wid); }
  private stateRef(key: string) { return this.db.collection('stravaOAuthStates').doc(key); }

  async getConnection(uid: string) {
    const s = await this.connRef(uid).get();
    return s.exists ? (s.data() as StravaConnection) : null;
  }

  async countConnected() {
    const s = await this.db.collectionGroup('integrations').where('provider', '==', 'strava').count().get();
    return s.data().count;
  }

  async putState(key: string, s: OAuthState) { await this.stateRef(key).set({ ...s, expireAt: new Date(s.expireAt) }); }

  async takeState(key: string) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.stateRef(key));
      if (!snap.exists) return null;
      tx.delete(this.stateRef(key));
      const d = snap.data() as { uid: string; userGen: number; expireAt: { toMillis(): number } };
      return { uid: d.uid, userGen: d.userGen, expireAt: d.expireAt.toMillis() };
    });
  }

  async connect(uid: string, userGen: number, tokens: string, now: number, athleteKey?: string | null) {
    return this.db.runTransaction(async (tx) => {
      const [user, old] = await Promise.all([tx.get(this.userRef(uid)), tx.get(this.connRef(uid))]);
      const u = user.data() as UserDoc | undefined;
      if (!u || u.deleting || u.generation !== userGen) return null;
      const prev = old.data() as StravaConnection | undefined;
      const connGen = (prev?.connGen ?? 0) + 1;
      const conn: StravaConnection = {
        provider: 'strava', connGen, tokens, status: 'ok', connectedAt: now,
        // A reconnect keeps the user's choices.
        settings: prev?.settings ?? DEFAULT_SETTINGS, refreshLeaseUntil: 0, updatedAt: now,
        ...(athleteKey ? { athleteKey } : {}),
      };
      tx.set(this.connRef(uid), conn);
      return { uid, generation: u.generation, connGen };
    });
  }

  async usersForAthlete(athleteKey: string) {
    const integ = this.db.collectionGroup('integrations');
    const owner = (d: { ref: { parent: { parent: { id: string } | null } } }) => d.ref.parent.parent?.id;
    const match = await integ.where('athleteKey', '==', athleteKey).limit(5).get();
    const found = match.docs.map(owner).filter((u): u is string => !!u);
    if (found.length) return found;
    const all = await integ.where('provider', '==', 'strava').limit(500).get();
    return all.docs.filter((d) => !d.get('athleteKey')).map(owner).filter((u): u is string => !!u);
  }

  async removeIf(uid: string, connGen: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists || (snap.data() as StravaConnection).connGen !== connGen) return false;
      tx.delete(this.connRef(uid));
      return true;
    });
  }

  async disconnect(uid: string) {
    const tokens = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return null;
      tx.delete(this.connRef(uid));
      return (snap.data() as StravaConnection).tokens;
    });
    return tokens;
  }

  async setSettings(uid: string, s: StravaSettings, now: number) {
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.connRef(uid));
      if (!snap.exists) return false;
      tx.update(this.connRef(uid), { settings: s, updatedAt: now });
      return true;
    });
  }

  private async check(tx: Transaction, g: ConnGuard): Promise<StravaConnection | null> {
    const [user, conn] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.connRef(g.uid))]);
    const u = user.data() as UserDoc | undefined, c = conn.data() as StravaConnection | undefined;
    if (!u || u.deleting || u.generation !== g.generation || !c || c.connGen !== g.connGen) return null;
    return c;
  }

  async setStatus(g: ConnGuard, status: ConnStatus) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), { status });
      return true;
    });
  }

  async leaseRefresh(g: ConnGuard, now: number, ms: number) {
    return this.db.runTransaction(async (tx) => {
      const c = await this.check(tx, g);
      if (!c || c.refreshLeaseUntil > now) return null;
      tx.update(this.connRef(g.uid), { refreshLeaseUntil: now + ms });
      return { ...c, refreshLeaseUntil: now + ms };
    });
  }

  async saveTokens(g: ConnGuard, tokens: string) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return false;
      tx.update(this.connRef(g.uid), { tokens, refreshLeaseUntil: 0 });
      return true;
    });
  }

  async releaseLease(g: ConnGuard) {
    await this.db.runTransaction(async (tx) => {
      if (await this.check(tx, g)) tx.update(this.connRef(g.uid), { refreshLeaseUntil: 0 });
    });
  }

  async getDelivery(uid: string, wid: string) {
    const s = await this.delRef(uid, wid).get();
    return s.exists ? (s.data() as Delivery) : null;
  }

  async claim(g: ConnGuard, wid: string, now: number, replace?: ReadonlySet<DeliveryState>) {
    return this.db.runTransaction(async (tx) => {
      if (!(await this.check(tx, g))) return null;
      const snap = await tx.get(this.delRef(g.uid, wid));
      if (snap.exists && !(replace && replace.has((snap.data() as Delivery).state))) {
        const d = snap.data() as Delivery;
        if (d.state === 'claimed' && now - d.claimedAt > CLAIM_STALE_MS) {
          const lost: Delivery = { ...d, state: 'delivery_unknown', reason: 'timeout', updatedAt: now };
          tx.set(this.delRef(g.uid, wid), lost);
          return { claimed: false as const, existing: lost };
        }
        return { claimed: false as const, existing: d };
      }
      const d: Delivery = { workoutId: wid, connGen: g.connGen, state: 'claimed', reason: null, claimedAt: now, handedAt: null, updatedAt: now, upload: null, tidyAt: now + 86_400_000 };
      if (snap.exists) tx.set(this.delRef(g.uid, wid), d); else tx.create(this.delRef(g.uid, wid), d);
      return { claimed: true as const };
    });
  }

  async updateDelivery(g: ConnGuard, wid: string, patch: Partial<Delivery>) {
    return this.db.runTransaction(async (tx) => {
      // A delivery already handed to Strava is recorded even if the user disconnected meanwhile.
      const [user, snap] = await Promise.all([tx.get(this.userRef(g.uid)), tx.get(this.delRef(g.uid, wid))]);
      const u = user.data() as UserDoc | undefined;
      if (!u || u.deleting || u.generation !== g.generation || !snap.exists) return false;
      const write: Record<string, unknown> = { ...patch };
      if (patch.upload === null) write.upload = FieldValue.delete();
      if (patch.tidyAt === null) write.tidyAt = FieldValue.delete();
      tx.update(this.delRef(g.uid, wid), write);
      return true;
    });
  }

  async releaseClaim(g: ConnGuard, wid: string) {
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.delRef(g.uid, wid));
      if (snap.exists && (snap.data() as Delivery).state === 'claimed') tx.delete(this.delRef(g.uid, wid));
    });
  }

  async recentDeliveries(uid: string, limit: number) {
    const s = await this.userRef(uid).collection('stravaDeliveries').orderBy('claimedAt', 'desc').limit(limit).get();
    return s.docs.map((d) => d.data() as Delivery);
  }

  async dueForTidy(now: number, limit: number) {
    const s = await this.db.collectionGroup('stravaDeliveries').where('tidyAt', '<=', now).orderBy('tidyAt').limit(limit).get();
    return s.docs.flatMap((d) => { const uid = d.ref.parent.parent?.id; return uid ? [{ uid, delivery: d.data() as Delivery }] : []; });
  }

  async deleteStates(uid: string) {
    for (;;) {
      const s = await this.db.collection('stravaOAuthStates').where('uid', '==', uid).limit(400).get();
      if (s.empty) return;
      const b = this.db.batch();
      s.docs.forEach((d) => b.delete(d.ref));
      await b.commit();
    }
  }
}
