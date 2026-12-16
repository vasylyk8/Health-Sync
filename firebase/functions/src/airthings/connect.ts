/**
 * Connecting Airthings (docs/integrations/plans/airthings.md). Airthings has no "sign in with" page for third-party
 * apps: each owner creates one API client (Client Credentials) in their Airthings dashboard and gives KROK its id and
 * secret. The server checks them against Airthings (a token and the device list), stores them encrypted (Cloud KMS,
 * bound to the user id, decryptable only by the sync identity), and queues the first sync. They never stay on the phone.
 *
 * Offered only to listed test accounts until AIRTHINGS_ENABLED is on, and that must stay off until Airthings has
 * said in writing that this use is allowed (their consumer API is "for personal use only").
 */
import { createHash } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { AirthingsClient, AirthingsError } from './client.js';
import type { AirthingsStatus, AirthingsStore, AirthingsSyncError } from './store.js';

export interface AirthingsStatusView {
  offered: boolean;
  connected: boolean;
  status: AirthingsStatus | null;
  errorCode: AirthingsSyncError | null;
  lastSyncAt: number | null;
  /** Rooms (devices) with readings. */
  rooms: number;
  days: number;
}

/**
 * Offered to everyone once AIRTHINGS_ENABLED is on; before that only to listed test accounts (first 8 hex chars of
 * sha256(uid)). Never offered to the review account or the synthetic monitor.
 */
export function airthingsOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

// Airthings client ids are UUIDs and secrets UUID-like strings; accept any sane token, never a control character.
const CRED_RE = /^[0-9A-Za-z._~+/=-]{8,200}$/;

export function parseCredentials(value: unknown): { clientId: string; clientSecret: string } {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  const clientId = typeof v.clientId === 'string' ? v.clientId.trim() : '';
  const clientSecret = typeof v.clientSecret === 'string' ? v.clientSecret.trim() : '';
  if (!CRED_RE.test(clientId)) throw bad('Enter the Client ID from your Airthings dashboard.');
  if (!CRED_RE.test(clientSecret)) throw bad('Enter the Client Secret from your Airthings dashboard.');
  return { clientId, clientSecret };
}

export interface ConnectDeps {
  store: AirthingsStore;
  crypter: Crypter;
  client: AirthingsClient;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  enqueueSync: (uid: string) => Promise<void>;
  purgeOld?: (uid: string, oldVersion: number) => Promise<void>;
  now?: () => number;
}

export async function connectAirthings(deps: ConnectDeps, uid: string, value: unknown, offered: boolean): Promise<AirthingsStatusView> {
  if (!offered) throw new AccountError('failed-precondition', 'Airthings is not available yet.');
  const creds = parseCredentials(value);
  // Each attempt is a token request at Airthings: keep wrong-secret loops from hammering it.
  if (!(await deps.hit(`airthings_connect_${uid}`, 10, 3_600_000))) throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  try {
    const t = await deps.client.token(creds.clientId, creds.clientSecret);
    const accounts = await deps.client.accounts(t.accessToken);
    let devices = 0;
    for (const a of accounts) devices += (await deps.client.devices(t.accessToken, a)).length;
    if (devices === 0) {
      log.info('airthings connect failed', { uid, code: 'no_devices' });
      throw new AccountError('failed-precondition', 'This Airthings account has no devices yet. Add a device in the Airthings app first, then try again.');
    }
  } catch (err) {
    if (err instanceof AccountError) throw err;
    const code = err instanceof AirthingsError ? err.code : 'internal';
    log.info('airthings connect failed', { uid, code });
    if (code === 'auth') throw new AccountError('invalid-argument', 'Airthings did not accept this Client ID and Secret. Check them in your Airthings dashboard.');
    if (code === 'changed') log.warn('airthings problem', { uid, job: 'connectAirthings', check: 'changed', note: err instanceof AirthingsError ? err.detail : undefined });
    throw new AccountError('unavailable', 'Airthings could not be reached. Try again in a few minutes.');
  }
  const now = (deps.now ?? Date.now)();
  const ct = await deps.crypter.encrypt(uid, JSON.stringify(creds));
  const res = await deps.store.connect(uid, ct, now);
  if (!res) throw new AccountError('failed-precondition', 'This account is not ready or is being deleted.');
  if (res.prevVersion > 0 && deps.purgeOld) await deps.purgeOld(uid, res.prevVersion).catch(() => undefined);
  log.info('airthings connected', { uid });
  // The import also starts within 3 hours from the schedule if queueing fails now.
  await deps.enqueueSync(uid).catch((err: { code?: string }) => log.warn('airthings problem', { uid, job: 'connectAirthings', check: 'enqueue_failed', code: err.code ?? 'internal' }));
  return airthingsStatus(deps.store, uid, true);
}

export async function airthingsStatus(store: AirthingsStore, uid: string, offered: boolean): Promise<AirthingsStatusView> {
  const c = await store.getConnection(uid);
  if (!c || c.status === 'disconnecting' || c.status === 'disconnected') {
    return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, rooms: 0, days: 0 };
  }
  return { offered: true, connected: true, status: c.status, errorCode: c.errorCode, lastSyncAt: c.lastSyncAt, rooms: c.rooms, days: c.days };
}

export interface DisconnectDeps {
  store: AirthingsStore;
  sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
}

/**
 * Disconnect: the stored client id and secret are deleted at once and any running sync is fenced (connVersion bump),
 * then every Airthings record is deleted. Airthings has nothing to revoke: the owner can delete the API client in their
 * dashboard (the sheet says so).
 */
export async function disconnectAirthings(deps: DisconnectDeps, uid: string): Promise<{ ok: true }> {
  const began = await deps.store.beginDisconnect(uid, Date.now());
  if (!began) return { ok: true };
  await purgeProvider(deps.sources, uid, 'airthings', began.oldVersion);
  await deps.store.finishDisconnect(uid, began.disconnectVersion);
  log.info('airthings disconnected', { uid });
  return { ok: true };
}

/** Account deletion: delete the stored credentials before users/{uid} goes (the data is deleted with the account). */
export async function airthingsBeforeDelete(store: AirthingsStore, uid: string): Promise<void> {
  await store.beginDisconnect(uid, Date.now()).catch(() => null);
}
