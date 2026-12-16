import type { Firestore } from 'firebase-admin/firestore';
import { AccountError } from '../account.js';
import { isInternal } from '../analytics/rollup.js';
import { log } from '../log.js';
import type { UserDoc } from '../store/types.js';

/**
 * Push notifications. Three kinds, each switched on separately in the app: sync alerts and workout reminders (the
 * reminder is a local notification on the phone; the server only stores the setting) and feature news, which needs its
 * own opt-in (an unticked box). Messages never contain Health values, sports or numbers.
 */

const DAY_MS = 86_400_000;
export const SYNC_STALE_MS = 3 * DAY_MS;
export const SYNC_ALERT_COOLDOWN_MS = 7 * DAY_MS;
const TOKEN_RE = /^[A-Za-z0-9_:-]{32,4096}$/;

export type PushSettings = NonNullable<UserDoc['push']>;

export function parsePushSettings(value: unknown): { token?: string | null; sync: boolean; workout: boolean; news: boolean } {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  const unknown = Object.keys(v).filter((k) => !['token', 'sync', 'workout', 'news'].includes(k));
  if (unknown.length) throw bad(`Unsupported field: ${unknown[0]}`);
  for (const k of ['sync', 'workout', 'news'] as const) if (typeof v[k] !== 'boolean') throw bad(`${k} must be true or false.`);
  if (v.token !== undefined && v.token !== null && (typeof v.token !== 'string' || !TOKEN_RE.test(v.token))) throw bad('token is invalid.');
  return { ...(v.token !== undefined ? { token: v.token as string | null } : {}), sync: v.sync as boolean, workout: v.workout as boolean, news: v.news as boolean };
}

/** Saves the phone's notification settings (and its push token, when given; null removes it). */
export async function setPushSettings(db: Firestore, uid: string, value: unknown, now = Date.now()): Promise<{ saved: true }> {
  const input = parsePushSettings(value);
  const ref = db.collection('users').doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AccountError('failed-precondition', 'Register the device first.');
    const user = snap.data() as UserDoc;
    if (user.deleting) throw new AccountError('failed-precondition', 'This account is being deleted.');
    const prev = user.push;
    const next: PushSettings = { ...(prev ?? {}), sync: input.sync, workout: input.workout, news: input.news, updatedAt: now };
    if (input.token === null) delete next.token;
    else if (input.token !== undefined) next.token = input.token;
    if (input.news && !prev?.news) next.newsOptInAt = now;
    tx.update(ref, { push: next });
  });
  log.info('push settings', { uid, op: `sync=${input.sync} workout=${input.workout} news=${input.news}` });
  return { saved: true };
}

export interface PushMessage { title: string; body: string; type: 'sync' | 'news' }
/** Sends one notification; 'invalid' means the token is no longer registered and should be forgotten. */
export interface PushSender { send(token: string, msg: PushMessage): Promise<'ok' | 'invalid'> }

/** Firebase Cloud Messaging through firebase-admin (APNs key uploaded in the Firebase console). */
export async function fcmSender(): Promise<PushSender> {
  const { getMessaging } = await import('firebase-admin/messaging');
  return {
    async send(token, msg) {
      try {
        await getMessaging().send({ token, notification: { title: msg.title, body: msg.body }, data: { type: msg.type }, apns: { payload: { aps: { sound: 'default' } } } });
        return 'ok';
      } catch (err) {
        const code = (err as { code?: string }).code ?? '';
        if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') return 'invalid';
        throw err;
      }
    },
  };
}

/**
 * A silent push (no alert, sound or text): asks the phone to run KROK briefly in the background, for example to pick up
 * a workout queued for the Apple Watch. iOS decides whether and when to deliver it. Returns false when there is no token
 * or the token is no longer registered (then it is forgotten).
 */
export async function sendSilentWake(db: Firestore, uid: string, kind: 'watch'): Promise<boolean> {
  const snap = await db.doc(`users/${uid}`).get();
  const token = (snap.data() as UserDoc | undefined)?.push?.token;
  if (!token || (snap.data() as UserDoc).deleting) return false;
  const { getMessaging } = await import('firebase-admin/messaging');
  try {
    await getMessaging().send({ token, data: { type: kind }, apns: { headers: { 'apns-push-type': 'background', 'apns-priority': '5' }, payload: { aps: { contentAvailable: true } } } });
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
      await db.doc(`users/${uid}`).update({ 'push.token': (await import('firebase-admin/firestore')).FieldValue.delete() });
      return false;
    }
    throw err;
  }
}

const eligible = (uid: string, u: UserDoc) => !u.deleting && !!u.push?.token && !isInternal({ uid, analytics: u.analytics });

async function deliver(db: Firestore, sender: PushSender, uid: string, token: string, msg: PushMessage, patch: Record<string, unknown>) {
  const r = await sender.send(token, msg);
  await db.doc(`users/${uid}`).update(r === 'invalid' ? { 'push.token': (await import('firebase-admin/firestore')).FieldValue.delete() } : patch);
  return r;
}

export const SYNC_ALERT: PushMessage = { title: 'KROK stopped syncing', body: 'Open KROK so your AI keeps seeing your latest training.', type: 'sync' };

/**
 * Daily: a sync alert to people with an assistant connected whose phone has not synced for 3 days, at most once a week.
 * Skipped for people who never synced (they are still setting up).
 */
export async function syncStoppedAlerts(db: Firestore, sender: PushSender, now = Date.now()) {
  const snap = await db.collection('users').where('push.sync', '==', true).get();
  let sent = 0, invalid = 0, failed = 0;
  for (const doc of snap.docs) {
    const u = doc.data() as UserDoc;
    if (!eligible(doc.id, u) || !Object.keys(u.connections ?? {}).length) continue;
    if (u.lastVisibleAt == null || now - u.lastVisibleAt < SYNC_STALE_MS) continue;
    if (u.push?.lastSyncAlertAt !== undefined && now - u.push.lastSyncAlertAt < SYNC_ALERT_COOLDOWN_MS) continue;
    try {
      const r = await deliver(db, sender, doc.id, u.push!.token!, SYNC_ALERT, { 'push.lastSyncAlertAt': now });
      if (r === 'ok') sent++; else invalid++;
    } catch (err) {
      failed++;
      log.error('sync alert failed', { uid: doc.id, code: (err as { code?: string }).code ?? 'internal' });
    }
  }
  log.info('sync alerts', { count: sent, op: `invalid=${invalid} failed=${failed}` });
  return { sent, invalid, failed };
}

/** Feature news to people who ticked "Also tell me about new features", checked at send time. Dry run counts only. */
export async function sendNews(db: Firestore, sender: PushSender, msg: { title: string; body: string }, opts: { dryRun: boolean; now?: number }) {
  if (!msg.title.trim() || !msg.body.trim() || msg.title.length > 60 || msg.body.length > 180) throw new Error('Title (max 60) and body (max 180) are required.');
  const now = opts.now ?? Date.now();
  const snap = await db.collection('users').where('push.news', '==', true).get();
  const targets = snap.docs.filter((d) => eligible(d.id, d.data() as UserDoc));
  if (opts.dryRun) return { recipients: targets.length, sent: 0, invalid: 0, failed: 0 };
  let sent = 0, invalid = 0, failed = 0;
  for (const d of targets) {
    try {
      const r = await deliver(db, sender, d.id, (d.data() as UserDoc).push!.token!, { ...msg, type: 'news' }, { 'push.lastNewsAt': now });
      if (r === 'ok') sent++; else invalid++;
    } catch { failed++; }
  }
  return { recipients: targets.length, sent, invalid, failed };
}
