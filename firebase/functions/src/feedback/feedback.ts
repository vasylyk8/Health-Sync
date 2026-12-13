import { randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { AccountError } from '../account.js';
import { recordProductEvent } from '../analytics/events.js';
import { AnalyticsQueryError } from '../analytics/query.js';
import { MIN_GROUP } from '../analytics/rollup.js';
import { log } from '../log.js';
import type { UserDoc } from '../store/types.js';

/**
 * Messages people send to KROK ("Message us", and the one-question card for top users).
 * Stored in users/{uid}/feedback/{id}, so deleting the account deletes them. The text and the optional reply email
 * never go to logs, analytics or the daily report; the owner reads them only with the `feedback` analytics tool, which
 * never shows the account ID and records each read.
 */

const DAY_MS = 86_400_000;
export const FEEDBACK_KINDS = ['message', 'top_user'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const MAX_FEEDBACK_CHARS = 2000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/;

/** A top user: used KROK (a successful AI data call) on at least this many different days in the last TOP_USER_WINDOW_DAYS. About 25% of people. */
export const TOP_USER_MIN_DAYS = 3;
export const TOP_USER_WINDOW_DAYS = 14;
/** "Not now" on the card hides it this long; after TOP_USER_MAX_LATERS of them it is never shown again. */
export const TOP_USER_LATER_DAYS = 14;
export const TOP_USER_MAX_LATERS = 2;
/** The card waits until the account (made when the app is first opened) is at least this many days old. */
export const TOP_USER_MIN_ACCOUNT_DAYS = 7;

export interface FeedbackDoc {
  kind: FeedbackKind;
  text: string;
  /** Only when the person ticked "Email me about this". */
  replyEmail?: string;
  at: number;
  /** Whether the person was a top user when they sent it. */
  topUser: boolean;
  appVersion?: string;
  /** Random id the owner sees instead of any account id. */
  ref: string;
}

/** Calendar-day key in the person's time zone (UTC if unknown or invalid). */
function dayKey(at: number, tz: string | null | undefined): string {
  try { return new Date(at).toLocaleDateString('en-CA', { timeZone: tz || 'UTC' }); } catch { return new Date(at).toISOString().slice(0, 10); }
}

/** Distinct days with a successful AI data call in the last `windowDays` (today included), in the person's time zone. */
export function activeDays(calls: { at: number; ok: boolean }[], now: number, tz: string | null | undefined, windowDays = TOP_USER_WINDOW_DAYS): number {
  const first = dayKey(now - (windowDays - 1) * DAY_MS, tz);
  return new Set(calls.filter((c) => c.ok && c.at >= now - (windowDays + 1) * DAY_MS).map((c) => dayKey(c.at, tz)).filter((d) => d >= first)).size;
}

async function isTopUser(db: Firestore, uid: string, tz: string | null | undefined, now: number): Promise<boolean> {
  const snap = await db.collection('accessLog').where('uid', '==', uid).select('at', 'ok').get();
  return activeDays(snap.docs.map((d) => ({ at: Number(d.get('at')), ok: d.get('ok') === true })), now, tz) >= TOP_USER_MIN_DAYS;
}

/** Whether the app should show the top-user card now. Never throws: a failure only hides the card. */
export async function topUserAsk(db: Firestore, uid: string, now = Date.now()): Promise<boolean> {
  try {
    const snap = await db.collection('users').doc(uid).get();
    if (!snap.exists) return false;
    const user = snap.data() as UserDoc;
    const ask = user.topUserAsk;
    if (user.deleting || ask?.answeredAt || (ask?.laters ?? 0) >= TOP_USER_MAX_LATERS) return false;
    if (ask?.laterAt && now - ask.laterAt < TOP_USER_LATER_DAYS * DAY_MS) return false;
    if (typeof user.createdAt === 'number' && now - user.createdAt < TOP_USER_MIN_ACCOUNT_DAYS * DAY_MS) return false;
    return await isTopUser(db, uid, user.tz, now);
  } catch (err) {
    log.warn('top user check failed', { uid, code: (err as { code?: string }).code ?? 'internal' });
    return false;
  }
}

export function parseFeedback(value: unknown): { kind: FeedbackKind; text: string; replyEmail?: string; appVersion?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AccountError('invalid-argument', 'Send an object.');
  const raw = value as Record<string, unknown>;
  const extra = Object.keys(raw).filter((k) => !['kind', 'text', 'replyEmail', 'appVersion'].includes(k));
  if (extra.length) throw new AccountError('invalid-argument', `Unsupported field: ${extra[0]}`);
  if (typeof raw.kind !== 'string' || !(FEEDBACK_KINDS as readonly string[]).includes(raw.kind)) throw new AccountError('invalid-argument', `kind must be one of: ${FEEDBACK_KINDS.join(', ')}`);
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (!text) throw new AccountError('invalid-argument', 'Write a message first.');
  if (text.length > MAX_FEEDBACK_CHARS) throw new AccountError('invalid-argument', `A message can be at most ${MAX_FEEDBACK_CHARS} characters.`);
  let replyEmail: string | undefined;
  if (raw.replyEmail !== undefined && raw.replyEmail !== null && raw.replyEmail !== '') {
    replyEmail = typeof raw.replyEmail === 'string' ? raw.replyEmail.trim() : '';
    if (!EMAIL_RE.test(replyEmail) || replyEmail.length > 254) throw new AccountError('invalid-argument', 'This email address does not look right.');
  }
  if (raw.appVersion !== undefined && (typeof raw.appVersion !== 'string' || !VERSION_RE.test(raw.appVersion))) throw new AccountError('invalid-argument', 'appVersion is invalid.');
  return { kind: raw.kind as FeedbackKind, text, ...(replyEmail ? { replyEmail } : {}), ...(raw.appVersion ? { appVersion: raw.appVersion as string } : {}) };
}

/** Stores one message. A top-user answer also closes the card for good. */
export async function sendFeedback(db: Firestore, uid: string, value: unknown, now = Date.now()): Promise<{ sent: true; id: string }> {
  const input = parseFeedback(value);
  const userRef = db.collection('users').doc(uid);
  const user = await userRef.get();
  if (user.exists && user.get('deleting') === true) throw new AccountError('failed-precondition', 'This account is being deleted.');
  const topUser = input.kind === 'top_user' || await isTopUser(db, uid, user.exists ? (user.get('tz') as string | null) : null, now).catch(() => false);
  const doc: FeedbackDoc = { kind: input.kind, text: input.text, at: now, topUser, ref: randomBytes(4).toString('hex'),
    ...(input.replyEmail ? { replyEmail: input.replyEmail } : {}), ...(input.appVersion ? { appVersion: input.appVersion } : {}) };
  const batch = db.batch();
  const docRef = userRef.collection('feedback').doc();
  batch.set(docRef, doc);
  if (input.kind === 'top_user' && user.exists) batch.update(userRef, { 'topUserAsk.answeredAt': now });
  await batch.commit();
  // Never the text or the email.
  log.info('feedback received', { uid, kind: input.kind, withEmail: !!input.replyEmail });
  return { sent: true, id: docRef.id };
}

const FEEDBACK_ID_RE = /^[A-Za-z0-9]{1,64}$/;

/** The optional reply email, asked after the message was sent: added to that message only. */
export async function addFeedbackEmail(db: Firestore, uid: string, value: unknown): Promise<{ ok: true }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AccountError('invalid-argument', 'Send an object.');
  const raw = value as Record<string, unknown>;
  const extra = Object.keys(raw).filter((k) => !['id', 'replyEmail'].includes(k));
  if (extra.length) throw new AccountError('invalid-argument', `Unsupported field: ${extra[0]}`);
  if (typeof raw.id !== 'string' || !FEEDBACK_ID_RE.test(raw.id)) throw new AccountError('invalid-argument', 'id is invalid.');
  const replyEmail = typeof raw.replyEmail === 'string' ? raw.replyEmail.trim() : '';
  if (!EMAIL_RE.test(replyEmail) || replyEmail.length > 254) throw new AccountError('invalid-argument', 'This email address does not look right.');
  const ref = db.collection('users').doc(uid).collection('feedback').doc(raw.id);
  const snap = await ref.get();
  if (!snap.exists) throw new AccountError('not-found', 'Message not found.');
  await ref.update({ replyEmail });
  log.info('feedback email added', { uid });
  return { ok: true };
}

/** "Not now" on the top-user card. Also recorded as a `top_user_card_dismissed` product event (name and time only, 90 days). */
export async function snoozeTopUserAsk(db: Firestore, uid: string, now = Date.now()): Promise<{ ok: true }> {
  const ref = db.collection('users').doc(uid);
  const snoozed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const ask = (snap.data() as UserDoc).topUserAsk;
    tx.update(ref, { topUserAsk: { ...(ask ?? {}), laterAt: now, laters: (ask?.laters ?? 0) + 1 } });
    return true;
  });
  // Counting must never fail the person's "Not now".
  if (snoozed) {
    await recordProductEvent(db, uid, { name: 'top_user_card_dismissed' }, now, {}, { server: true })
      .catch((err) => log.warn('top user card event not recorded', { uid, code: (err as { code?: string }).code ?? 'internal' }));
  }
  return { ok: true };
}

/** A count of people for the owner: 0, "fewer than 5", or the number. */
export function peopleCount(n: number): number | 'fewer than 5' {
  return n > 0 && n < MIN_GROUP ? 'fewer than 5' : n;
}

/**
 * The top-user card in a period, in distinct people, never linked to anyone:
 * shown = the app reported the card's screen (screen_viewed top_user);
 * sent = a top_user message was stored (users/{uid}/feedback, the source of truth since the card exists);
 * dismissed = "Not now": a top_user_card_dismissed event, or the account's last "Not now" time (covers days before the event existed).
 */
export function summarizeTopUserCard(input: { shown: Iterable<string>; sent: Iterable<string>; dismissed: Iterable<string> }) {
  const n = (x: Iterable<string>) => new Set(x).size;
  return {
    peopleShown: peopleCount(n(input.shown)),
    peopleSentMessage: peopleCount(n(input.sent)),
    peopleDismissed: peopleCount(n(input.dismissed)),
  };
}

const ACCESS_TTL_MS = 365 * DAY_MS;

/** The owner's view: messages from the last `days` days, newest first, without account ids. Each read is recorded. */
export async function listFeedback(db: Firestore, days: number, now = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new AnalyticsQueryError('bad_request', 'days must be from 1 to 365.');
  const snap = await db.collectionGroup('feedback').where('at', '>=', now - days * DAY_MS).get();
  const messages = snap.docs
    .filter((d) => d.ref.parent.parent?.parent.id === 'users')
    .map((d) => d.data() as FeedbackDoc)
    .sort((a, b) => b.at - a.at)
    .map((f) => ({ ref: f.ref, sent: new Date(f.at).toISOString(), kind: f.kind === 'top_user' ? 'top user card' : 'message', fromTopUser: f.topUser, text: f.text, replyEmail: f.replyEmail ?? null, appVersion: f.appVersion ?? null }));
  await db.collection('analyticsAccess').add({ tool: 'feedback', labels: messages.map((m) => m.ref).slice(0, 500), count: messages.length, at: now, expireAt: new Date(now + ACCESS_TTL_MS) });
  return {
    period_days: days, total: messages.length, from_top_users: messages.filter((m) => m.fromTopUser).length, messages,
    notes: ['Messages people sent from the KROK app. They may contain health details: do not copy them anywhere else.',
      'replyEmail is set only when the person chose to add an email after sending; use it only to answer that message, from support@2ndopinions.ai.',
      `A top user used KROK on at least ${TOP_USER_MIN_DAYS} different days in the ${TOP_USER_WINDOW_DAYS} days before sending; the card is shown only to accounts at least ${TOP_USER_MIN_ACCOUNT_DAYS} days old.`],
  };
}
