/**
 * What the app can do with Final Surge: connect (verify the login, store it encrypted, start the first import),
 * disconnect (delete the login and every stored plan), choose whether AI assistants may read the plan, and see status.
 * These run as the shared runtime account, which may encrypt but never decrypt.
 */
import { createHash } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import { FinalSurgeClient, FinalSurgeError } from './client.js';
import type { Crypter } from './crypto.js';
import type { ConnectionStatus, PlanStore, SyncErrorCode } from './store.js';
import { log } from '../log.js';

export interface FinalSurgeStatus {
  /** Whether the app shows the Final Surge row for this account. */
  offered: boolean;
  connected: boolean;
  status: ConnectionStatus | null;
  errorCode: SyncErrorCode | null;
  lastSyncAt: number | null;
  planned: number;
  shareWithAI: boolean;
}

/**
 * Final Surge is offered to everyone once FINAL_SURGE_ENABLED is on; before that only to the listed test accounts
 * (labels: first 8 hex characters of sha256(uid), as the analytics-internal task prints them). Never to review accounts.
 */
export function finalSurgeOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  // App Review and the AI directories must see the feature (hidden features break App Store guideline 2.3.1); the
  // review account holds a sample plan instead of a Final Surge login. The synthetic monitor never sees it.
  if (isReviewerUid(uid)) return true;
  if (uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export function parseLogin(value: unknown): { email: string; password: string } {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  const email = typeof v.email === 'string' ? v.email.trim() : '';
  if (!email || email.length > 254 || CONTROL.test(email) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter the email address you use for Final Surge.');
  if (typeof v.password !== 'string' || v.password.length < 1 || v.password.length > 200 || CONTROL.test(v.password)) throw bad('Enter your Final Surge password.');
  return { email, password: v.password };
}

export interface ConnectDeps {
  store: PlanStore;
  crypter: Crypter;
  client: FinalSurgeClient;
  /** Rate limit per account (true = allowed). */
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  /** Starts the first import in the sync function. */
  enqueueSync: (uid: string) => Promise<void>;
  now?: () => number;
}

export async function connectFinalSurge(deps: ConnectDeps, uid: string, value: unknown, offered: boolean): Promise<FinalSurgeStatus> {
  if (!offered) throw new AccountError('failed-precondition', 'Final Surge is not available yet.');
  const login = parseLogin(value);
  // The review account's sample plan must survive whatever a reviewer types: never contact Final Surge, never overwrite.
  if (await isReviewSample(deps.store, uid)) {
    log.info('finalsurge sample kept', { uid });
    return finalSurgeStatus(deps.store, uid, true);
  }
  // Each attempt is a login at Final Surge: keep wrong-password loops from hammering it.
  if (!(await deps.hit(`finalsurge_connect_${uid}`, 10, 3_600_000))) throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  let session;
  try {
    session = await deps.client.login(login.email, login.password);
  } catch (err) {
    const code = err instanceof FinalSurgeError ? err.code : 'internal';
    log.info('finalsurge connect failed', { uid, code });
    if (code === 'bad_login') throw new AccountError('invalid-argument', 'Final Surge did not accept this email and password.');
    if (code === 'changed') log.warn('finalsurge problem', { uid, job: 'connectFinalSurge', check: 'changed' });
    throw new AccountError('unavailable', 'Final Surge could not be reached. Try again in a few minutes.');
  }
  const now = (deps.now ?? Date.now)();
  const [loginCt, sessionCt] = await Promise.all([
    deps.crypter.encrypt(uid, JSON.stringify(login)),
    deps.crypter.encrypt(uid, JSON.stringify(session)),
  ]);
  const res = await deps.store.connect(uid, { login: loginCt, session: sessionCt, shareWithAI: true }, now);
  if (!res) throw new AccountError('failed-precondition', 'This account is not ready or is being deleted.');
  log.info('finalsurge connected', { uid });
  // The import also starts within 3 hours from the schedule if queueing fails now.
  await deps.enqueueSync(uid).catch((err: { code?: string }) => log.warn('finalsurge problem', { uid, job: 'connectFinalSurge', check: 'enqueue_failed', code: err.code ?? 'internal' }));
  return finalSurgeStatus(deps.store, uid, true);
}

/** The shared review account holding its sample plan (scripts/synthetic/reviewer-plan.mjs). */
async function isReviewSample(store: PlanStore, uid: string): Promise<boolean> {
  return isReviewerUid(uid) && (await store.getConnection(uid))?.sample === true;
}

export async function disconnectFinalSurge(store: PlanStore, uid: string): Promise<{ ok: true }> {
  // Every reviewer shares this account: a reviewer tapping Disconnect must not remove the sample for the next one.
  if (await isReviewSample(store, uid)) {
    log.info('finalsurge sample kept', { uid });
    return { ok: true };
  }
  await store.disconnect(uid);
  log.info('finalsurge disconnected', { uid });
  return { ok: true };
}

export async function setFinalSurgeSharing(store: PlanStore, uid: string, value: unknown): Promise<FinalSurgeStatus> {
  const on = (value as { on?: unknown } | null)?.on;
  if (typeof on !== 'boolean') throw new AccountError('invalid-argument', 'on must be true or false.');
  if (!(await store.setShare(uid, on))) throw new AccountError('failed-precondition', 'Connect Final Surge first.');
  log.info('finalsurge sharing', { uid, status: on ? 'on' : 'off' });
  return finalSurgeStatus(store, uid, true);
}

export async function finalSurgeStatus(store: PlanStore, uid: string, offered: boolean): Promise<FinalSurgeStatus> {
  const c = await store.getConnection(uid);
  if (!c) return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, planned: 0, shareWithAI: false };
  return { offered: true, connected: true, status: c.status, errorCode: c.errorCode, lastSyncAt: c.lastSyncAt, planned: c.planned, shareWithAI: c.shareWithAI };
}
