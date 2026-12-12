/**
 * Strava access tokens last 6 hours and every refresh returns a new refresh token, invalidating the old one at once.
 * Two refreshes at the same time would therefore lose the connection, so a refresh holds a lease on the connection and
 * re-reads it inside the lease (another run may already have refreshed). Runs only as the Strava identity, which alone
 * may decrypt (docs/STRAVA.md).
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { StravaError, type StravaClient, type TokenSet } from './client.js';
import type { ConnGuard, StravaConnection, StravaStore } from './store.js';
import { log } from '../log.js';

export const REFRESH_MARGIN_MS = 5 * 60_000;
const LEASE_MS = 20_000;

export class StravaGone extends Error {
  constructor(readonly why: 'disconnected' | 'reconnect') { super(`Strava connection ${why}.`); }
}

export const sealTokens = (c: Crypter, uid: string, t: TokenSet) => c.encrypt(uid, JSON.stringify({ a: t.accessToken, r: t.refreshToken, x: t.expiresAt }));

export async function openTokens(c: Crypter, uid: string, ciphertext: string): Promise<TokenSet> {
  const o = JSON.parse(await c.decrypt(uid, ciphertext)) as { a?: unknown; r?: unknown; x?: unknown };
  if (typeof o.a !== 'string' || typeof o.r !== 'string' || typeof o.x !== 'number') throw new Error('Stored Strava tokens are unreadable.');
  return { accessToken: o.a, refreshToken: o.r, expiresAt: o.x };
}

export interface TokenDeps {
  store: StravaStore;
  crypter: Crypter;
  client: StravaClient;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** A valid access token for this connection, refreshing it first when it expires within 5 minutes. */
export async function accessToken(deps: TokenDeps, g: ConnGuard): Promise<string> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; attempt < 8; attempt++) {
    const conn = await deps.store.getConnection(g.uid);
    if (!conn || conn.connGen !== g.connGen) throw new StravaGone('disconnected');
    if (conn.status === 'reconnect') throw new StravaGone('reconnect');
    const t = await openTokens(deps.crypter, g.uid, conn.tokens);
    if (t.expiresAt > deps.now() + REFRESH_MARGIN_MS) return t.accessToken;
    const leased = await deps.store.leaseRefresh(g, deps.now(), LEASE_MS);
    if (!leased) { await sleep(1_000 + attempt * 500); continue; }
    return refreshUnderLease(deps, g, leased);
  }
  throw new StravaError('network', 0);
}

/**
 * Asks Strava whether KROK still has access, by refreshing the tokens even though they are still valid (KROK may call
 * no read endpoint to check). Used when Strava says the athlete removed KROK: the notice is not signed, so KROK only
 * acts on it once Strava refuses the connection's own refresh token.
 */
export async function confirmAccess(deps: TokenDeps, g: ConnGuard): Promise<'authorized' | 'revoked' | 'gone'> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; attempt < 8; attempt++) {
    const conn = await deps.store.getConnection(g.uid);
    if (!conn || conn.connGen !== g.connGen) return 'gone';
    if (conn.status === 'reconnect') return 'revoked';
    const leased = await deps.store.leaseRefresh(g, deps.now(), LEASE_MS);
    if (!leased) { await sleep(1_000 + attempt * 500); continue; }
    try {
      await refreshUnderLease(deps, g, leased, true);
      return 'authorized';
    } catch (err) {
      if (err instanceof StravaGone) return err.why === 'reconnect' ? 'revoked' : 'gone';
      throw err;
    }
  }
  throw new StravaError('network', 0);
}

async function refreshUnderLease(deps: TokenDeps, g: ConnGuard, conn: StravaConnection, force = false): Promise<string> {
  // Read inside the lease: a run that finished just before may have stored fresh tokens.
  const t = await openTokens(deps.crypter, g.uid, conn.tokens);
  if (!force && t.expiresAt > deps.now() + REFRESH_MARGIN_MS) { await deps.store.releaseLease(g); return t.accessToken; }
  let fresh: TokenSet;
  try {
    fresh = await deps.client.refresh(t.refreshToken);
  } catch (err) {
    if (err instanceof StravaError && (err.code === 'unauthorized' || err.code === 'bad_request')) {
      // The athlete revoked KROK on Strava, or the refresh token was lost: only a new connect helps.
      await deps.store.setStatus(g, 'reconnect');
      await deps.store.releaseLease(g);
      log.info('strava needs reconnect', { uid: g.uid, code: err.code });
      throw new StravaGone('reconnect');
    }
    await deps.store.releaseLease(g);
    throw err;
  }
  // From here the old refresh token no longer works: store the new pair before anything else.
  const sealed = await sealTokens(deps.crypter, g.uid, fresh);
  if (!(await deps.store.saveTokens(g, sealed))) {
    // Disconnected during the refresh: the revoke queued then holds the old token, which no longer works. Revoke the new one.
    await deps.client.revoke(fresh).catch(() => log.warn('strava problem', { uid: g.uid, check: 'revoke_after_refresh_failed' }));
    throw new StravaGone('disconnected');
  }
  return fresh.accessToken;
}
