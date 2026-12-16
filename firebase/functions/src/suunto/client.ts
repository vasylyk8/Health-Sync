/**
 * Suunto Cloud API client (https://apizone.suunto.com).
 *
 * Authentication:
 *   - OAuth 2.0 at https://cloudapi-oauth.suunto.com (/oauth/authorize without `scope=`, /oauth/token HTTP Basic Auth)
 *   - Every Data API call to https://cloudapi.suunto.com carries both Bearer access token AND Ocp-Apim-Subscription-Key
 *   - Disconnect calls GET /oauth/deauthorize?client_id=... best-effort
 *
 * Privacy / Safety:
 *   - JWT `user` claim (or top-level `user` field fallback) is SHA-256 hashed (`suunto:<lower>`) before persistence;
 *     raw Suunto usernames or emails are never persisted or logged.
 *   - APIM subscription-key 401 errors throw SuuntoUnavailableError (`unavailable`) — never SuuntoAuthError (`reconnect`).
 */
import { createHash } from 'node:crypto';
import type {
  SuuntoDailyActivitySample,
  SuuntoRecoverySample,
  SuuntoSleepSample,
  SuuntoTokenGrant,
  SuuntoWorkoutSummary,
} from './types.js';

export const SUUNTO_AUTH_BASE = 'https://cloudapi-oauth.suunto.com';
export const SUUNTO_API_BASE = 'https://cloudapi.suunto.com';

export type SuuntoErrorCode = 'auth' | 'rate_limit' | 'unavailable' | 'changed' | 'forbidden_endpoint';

export class SuuntoError extends Error {
  constructor(
    public readonly code: SuuntoErrorCode,
    message: string,
    public readonly detail?: string,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'SuuntoError';
  }
}

export class SuuntoAuthError extends SuuntoError {
  constructor(message: string, detail?: string) {
    super('auth', message, detail);
    this.name = 'SuuntoAuthError';
  }
}

export class SuuntoRateLimitError extends SuuntoError {
  constructor(message: string, detail?: string, retryAfterSec?: number) {
    super('rate_limit', message, detail, retryAfterSec);
    this.name = 'SuuntoRateLimitError';
  }
}

export class SuuntoUnavailableError extends SuuntoError {
  constructor(message: string, detail?: string) {
    super('unavailable', message, detail);
    this.name = 'SuuntoUnavailableError';
  }
}

export class SuuntoForbiddenEndpointError extends SuuntoError {
  constructor(message: string, detail?: string) {
    super('forbidden_endpoint', message, detail);
    this.name = 'SuuntoForbiddenEndpointError';
  }
}

const TIMEOUT_MS = 20_000;
const FIT_TIMEOUT_MS = 30_000;

function retryAfter(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const sec = Number(h);
  if (Number.isFinite(sec) && sec > 0) return sec;
  const dateMs = Date.parse(h);
  if (Number.isFinite(dateMs)) {
    const diff = Math.ceil((dateMs - Date.now()) / 1000);
    return diff > 0 ? diff : undefined;
  }
  return undefined;
}

/** Parses JWT `user` claim without validating external signature (token arrived over TLS from token endpoint). */
export function extractSuuntoUsername(accessToken: string, fallbackUser?: unknown): string | null {
  const parts = accessToken.split('.');
  if (parts.length >= 2 && parts[1]) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
      if (typeof payload.user === 'string' && payload.user.trim()) return payload.user.trim();
    } catch {
      // Ignore malformed JWT segment; fall through to top-level field
    }
  }
  if (typeof fallbackUser === 'string' && fallbackUser.trim()) return fallbackUser.trim();
  return null;
}

export function hashSuuntoUser(username: string): string | null {
  const clean = username.trim().toLowerCase();
  if (!clean) return null;
  return createHash('sha256').update(`suunto:${clean}`).digest('hex');
}

export function authorizeUrl(args: { clientId: string; redirectUri: string; state: string; authBase?: string }): string {
  const base = args.authBase ?? SUUNTO_AUTH_BASE;
  const u = new URL(`${base}/oauth/authorize`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', args.clientId);
  u.searchParams.set('redirect_uri', args.redirectUri);
  u.searchParams.set('state', args.state);
  return u.toString();
}

export class SuuntoClient {
  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly authBase: string = SUUNTO_AUTH_BASE,
    private readonly apiBase: string = SUUNTO_API_BASE,
  ) {}

  async exchangeCode(args: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
  }): Promise<SuuntoTokenGrant> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: args.code,
      redirect_uri: args.redirectUri,
    });
    return this.requestToken(args.clientId, args.clientSecret, body);
  }

  async refreshToken(args: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
  }): Promise<SuuntoTokenGrant> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: args.refreshToken,
    });
    return this.requestToken(args.clientId, args.clientSecret, body);
  }

  private async requestToken(clientId: string, clientSecret: string, body: URLSearchParams): Promise<SuuntoTokenGrant> {
    const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
    const res = await this.doFetch(`${this.authBase}/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });
    const text = await res.text().catch(() => '');
    const lower = text.toLowerCase();
    if (res.status === 401 || (res.status === 400 && (lower.includes('invalid_grant') || lower.includes('invalid_token') || lower.includes('expired') || lower.includes('revoked')))) {
      throw new SuuntoAuthError(`Suunto token rejected (${res.status})`, `token:${res.status}`);
    }
    if (res.status === 400 || res.status === 403) {
      throw new SuuntoUnavailableError(`Suunto token client config rejected (${res.status})`, `token:${res.status}`);
    }
    if (res.status === 429) {
      throw new SuuntoRateLimitError('Suunto token rate limit', 'token:429', retryAfter(res));
    }
    if (res.status >= 500) {
      throw new SuuntoUnavailableError(`Suunto auth server error (${res.status})`, `token:${res.status}`);
    }
    if (!res.ok) {
      throw new SuuntoError('changed', `Unexpected Suunto token status ${res.status}`, `token:${res.status}`);
    }
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new SuuntoError('changed', 'Suunto token returned invalid JSON', 'token:bad_json');
    }
    const accessToken = typeof json.access_token === 'string' ? json.access_token : '';
    const refreshToken = typeof json.refresh_token === 'string' ? json.refresh_token : '';
    const expiresIn = typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) ? json.expires_in : 86_400;
    if (!accessToken || !refreshToken) {
      throw new SuuntoError('changed', 'Suunto token response missing fields', 'token:missing_fields');
    }
    const username = extractSuuntoUsername(accessToken, json.user) ?? undefined;
    return {
      accessToken,
      refreshToken,
      expiresAt: this.now() + expiresIn * 1000,
      ...(username ? { username } : {}),
    };
  }

  /** Best-effort token revocation on disconnect (GET /oauth/deauthorize?client_id=...). */
  async deauthorize(clientId: string, accessToken: string): Promise<void> {
    const qs = new URLSearchParams({ client_id: clientId });
    const res = await this.doFetch(`${this.authBase}/oauth/deauthorize?${qs}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok || res.status === 401 || res.status === 404) return;
    if (res.status === 429) throw new SuuntoRateLimitError('Suunto deauthorize rate limit', 'deauth:429', retryAfter(res));
    if (res.status >= 500) throw new SuuntoUnavailableError(`Suunto deauthorize error ${res.status}`, `deauth:${res.status}`);
  }

  async listWorkouts(
    accessToken: string,
    subscriptionKey: string,
    opts: { sinceMs: number; untilMs?: number; limit?: number; offset?: number },
  ): Promise<SuuntoWorkoutSummary[]> {
    const limit = opts.limit ?? 100;
    const offset = opts.offset ?? 0;
    const qs = new URLSearchParams({
      since: String(Math.max(0, Math.floor(opts.sinceMs))),
      limit: String(limit),
      offset: String(offset),
      'filter-by-modification-time': 'true',
    });
    if (typeof opts.untilMs === 'number' && Number.isFinite(opts.untilMs)) {
      qs.set('until', String(Math.floor(opts.untilMs)));
    }
    const data = await this.apiJson(`/v3/workouts/?${qs}`, accessToken, subscriptionKey, false);
    return extractArray<SuuntoWorkoutSummary>(data, ['payload', 'workouts']);
  }

  async fetchWorkoutFit(accessToken: string, subscriptionKey: string, workoutKey: string): Promise<Uint8Array | null> {
    const path = `/v3/workouts/${encodeURIComponent(workoutKey)}/fit`;
    const res = await this.apiRequest(path, accessToken, subscriptionKey, true, FIT_TIMEOUT_MS);
    if (!res) return null;
    if (res.status === 204) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.length > 0 ? buf : null;
  }

  async fetchSleep(accessToken: string, subscriptionKey: string, fromMs: number, toMs: number): Promise<SuuntoSleepSample[]> {
    const qs = new URLSearchParams({ from: String(Math.floor(fromMs)), to: String(Math.floor(toMs)) });
    const data = await this.apiJson(`/247samples/sleep?${qs}`, accessToken, subscriptionKey, true);
    return extractArray<SuuntoSleepSample>(data, ['payload', 'data', 'sleep', 'samples']);
  }

  async fetchRecovery(accessToken: string, subscriptionKey: string, fromMs: number, toMs: number): Promise<SuuntoRecoverySample[]> {
    const qs = new URLSearchParams({ from: String(Math.floor(fromMs)), to: String(Math.floor(toMs)) });
    const data = await this.apiJson(`/247samples/recovery?${qs}`, accessToken, subscriptionKey, true);
    return extractArray<SuuntoRecoverySample>(data, ['payload', 'data', 'recovery', 'samples']);
  }

  async fetchDailyActivity(
    accessToken: string,
    subscriptionKey: string,
    startDateYmd: string,
    endDateYmd: string,
  ): Promise<SuuntoDailyActivitySample[]> {
    const qs = new URLSearchParams({ startdate: startDateYmd, enddate: endDateYmd });
    const data = await this.apiJson(`/247/daily-activity-statistics?${qs}`, accessToken, subscriptionKey, true);
    return extractArray<SuuntoDailyActivitySample>(data, ['payload', 'data', 'activity', 'statistics']);
  }

  private async apiJson(
    path: string,
    accessToken: string,
    subscriptionKey: string,
    optionalEndpoint: boolean,
  ): Promise<unknown> {
    const res = await this.apiRequest(path, accessToken, subscriptionKey, optionalEndpoint, TIMEOUT_MS);
    if (!res) return [];
    if (res.status === 204) return [];
    try {
      return await res.json();
    } catch {
      throw new SuuntoError('changed', 'Suunto returned invalid JSON', `json:${path.split('?')[0]}`);
    }
  }

  private async apiRequest(
    path: string,
    accessToken: string,
    subscriptionKey: string,
    optionalEndpoint: boolean,
    timeoutMs: number,
  ): Promise<Response | null> {
    const tag = path.split('?')[0]!.replace(/^\/+/, '').slice(0, 48);
    if (!subscriptionKey) {
      throw new SuuntoUnavailableError('Suunto subscription key missing', 'subscription_key');
    }
    const res = await this.doFetch(`${this.apiBase}${path}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Ocp-Apim-Subscription-Key': subscriptionKey,
        Accept: optionalEndpoint ? '*/*' : 'application/json',
      },
    }, timeoutMs);

    if (res.ok) return res;

    const text = await res.text().catch(() => '');
    const lower = text.toLowerCase();

    if (res.status === 401) {
      // Azure APIM returns 401 when Ocp-Apim-Subscription-Key is invalid/missing — never ask user to reconnect.
      if (lower.includes('subscription key') || lower.includes('ocp-apim') || lower.includes('invalid subscription')) {
        throw new SuuntoUnavailableError('Suunto subscription key rejected', `apim_key:${tag}`);
      }
      throw new SuuntoAuthError('Suunto Bearer token unauthorized', `${tag}:401`);
    }
    if (res.status === 429) {
      throw new SuuntoRateLimitError('Suunto API rate limit', `${tag}:429`, retryAfter(res));
    }
    if (res.status === 403) {
      if (lower.includes('out of call volume quota') || lower.includes('call volume quota') || lower.includes('rate limit') || lower.includes('quota')) {
        throw new SuuntoRateLimitError('Suunto call volume quota exceeded', `${tag}:403_quota`, retryAfter(res) ?? 3600);
      }
      if (optionalEndpoint) {
        throw new SuuntoForbiddenEndpointError(`Suunto endpoint unavailable (${res.status})`, `${tag}:403`);
      }
      throw new SuuntoUnavailableError(`Suunto API forbidden (${res.status})`, `${tag}:403`);
    }
    if (res.status === 404 && optionalEndpoint) {
      throw new SuuntoForbiddenEndpointError(`Suunto optional endpoint 404`, `${tag}:404`);
    }
    if (res.status >= 500) {
      throw new SuuntoUnavailableError(`Suunto server error (${res.status})`, `${tag}:${res.status}`);
    }
    throw new SuuntoError('changed', `Unexpected Suunto status ${res.status}`, `${tag}:${res.status}`);
  }

  private async doFetch(url: string, init: RequestInit, timeoutMs = TIMEOUT_MS): Promise<Response> {
    try {
      return await this.fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new SuuntoUnavailableError(`Suunto network error: ${(err as Error).message}`, 'network');
    }
  }
}

function extractArray<T>(data: unknown, keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  if (!data || typeof data !== 'object') return [];
  const rec = data as Record<string, unknown>;
  for (const k of keys) {
    if (Array.isArray(rec[k])) return rec[k] as T[];
  }
  return [];
}
