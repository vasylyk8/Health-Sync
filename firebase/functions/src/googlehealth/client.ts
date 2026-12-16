/**
 * Google Health API client (read-only), docs/integrations/plans/google-health.md.
 * Official docs: https://developers.google.com/health (API v4, checked 16 Dec 2026).
 *
 * - OAuth: https://accounts.google.com/o/oauth2/v2/auth (PKCE S256, access_type=offline, prompt=consent),
 *   token https://oauth2.googleapis.com/token, revoke https://oauth2.googleapis.com/revoke.
 * - Data: GET  https://health.googleapis.com/v4/users/me/identity            (is a Google Health account linked)
 *         GET  https://health.googleapis.com/v4/users/me/dataTypes/{type}/dataPoints?filter=&pageSize=&pageToken=
 *         POST https://health.googleapis.com/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp
 *
 * Never logs tokens, headers or response bodies; error details are an HTTP status or fixed words only.
 */

export const GH_API_BASE = 'https://health.googleapis.com/v4';
export const GH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GH_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const TIMEOUT_MS = 20_000;

export type GoogleHealthErrorCode = 'auth' | 'not_linked' | 'rate_limited' | 'server' | 'network' | 'changed';

export class GoogleHealthError extends Error {
  constructor(readonly code: GoogleHealthErrorCode, message: string, readonly detail?: string, readonly retryAfterSec?: number) {
    super(message);
    this.name = 'GoogleHealthError';
  }
}

export interface GoogleHealthGrant {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope: string[];
}

/** One data point as Google returns it: `name`, `dataSource` and one payload object named after the type. */
export type GhDataPoint = Record<string, unknown> & { name?: string };

export interface GhPage {
  points: GhDataPoint[];
  nextPageToken: string | null;
}

export interface GhStepsDay {
  /** YYYY-MM-DD (local civil date). */
  day: string;
  steps: number;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(Math.ceil(secs), 3600);
  return undefined;
}

function parseScopes(raw: unknown): string[] {
  if (typeof raw === 'string') return raw.split(/[\s,]+/).filter(Boolean);
  return [];
}

const two = (n: number) => String(n).padStart(2, '0');

/** Google's CivilDate / CivilDateTime date part ({year, month, day}) as YYYY-MM-DD, or null. */
export function civilDay(v: unknown): string | null {
  const d = (v && typeof v === 'object' && 'date' in (v as object) ? (v as { date: unknown }).date : v) as { year?: unknown; month?: unknown; day?: unknown } | null;
  if (!d || typeof d !== 'object') return null;
  const y = Number(d.year), m = Number(d.month), dd = Number(d.day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(dd) || y < 1970 || m < 1 || m > 12 || dd < 1 || dd > 31) return null;
  return `${y}-${two(m)}-${two(dd)}`;
}

const civil = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return { date: { year: y, month: m, day: d }, time: { hours: 0, minutes: 0, seconds: 0, nanos: 0 } };
};

export class GoogleHealthClient {
  calls = 0;

  constructor(private readonly fetchImpl: typeof fetch = fetch, private readonly apiBase = GH_API_BASE) {}

  async exchangeCode(a: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string }): Promise<GoogleHealthGrant> {
    return this.token(new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: a.clientId,
      client_secret: a.clientSecret,
      redirect_uri: a.redirectUri,
      code: a.code,
      code_verifier: a.verifier,
    }));
  }

  async refreshToken(a: { clientId: string; clientSecret: string; refreshToken: string }): Promise<GoogleHealthGrant> {
    return this.token(new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: a.clientId,
      client_secret: a.clientSecret,
      refresh_token: a.refreshToken,
    }));
  }

  private async token(form: URLSearchParams): Promise<GoogleHealthGrant> {
    this.calls++;
    let res: Response;
    try {
      res = await this.fetchImpl(GH_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form.toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GoogleHealthError('network', 'Could not reach Google.', 'network');
    }
    if (res.status === 429) throw new GoogleHealthError('rate_limited', 'Google asked KROK to slow down.', 'HTTP 429', parseRetryAfter(res.headers.get('retry-after')));
    if (res.status >= 500) throw new GoogleHealthError('server', 'Google is having trouble.', `HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new GoogleHealthError('changed', 'Google answered in an unexpected way.', `HTTP ${res.status} non_json`);
    if (!res.ok) {
      const err = typeof body.error === 'string' ? body.error : '';
      // KROK's own client being refused (bad or missing secret) is KROK's problem, never the user's.
      if (err === 'invalid_client' || err === 'unauthorized_client') throw new GoogleHealthError('server', 'Google refused KROK\'s client.', err);
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new GoogleHealthError('auth', 'Google did not accept KROK\'s access.', /^[a-z_]{1,40}$/.test(err) ? err : `HTTP ${res.status}`);
      }
      throw new GoogleHealthError('changed', 'Google answered in an unexpected way.', `HTTP ${res.status}`);
    }
    if (typeof body.access_token !== 'string' || !body.access_token) {
      throw new GoogleHealthError('changed', 'Google answered the sign-in in an unexpected way.', 'missing_access_token');
    }
    const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
    return {
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : null,
      expiresIn,
      scope: parseScopes(body.scope),
    };
  }

  /** Revokes the grant (refresh token revokes the whole grant). Throws so the caller can retry. */
  async revoke(token: string): Promise<void> {
    if (!token) return;
    this.calls++;
    let res: Response;
    try {
      res = await this.fetchImpl(GH_REVOKE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new GoogleHealthError('network', 'Could not reach Google.', 'network');
    }
    // 400 invalid_token means it is already revoked or expired: nothing left to revoke.
    if (res.ok || res.status === 400) return;
    throw new GoogleHealthError(res.status >= 500 ? 'server' : 'changed', 'Google did not confirm the revoke.', `HTTP ${res.status}`);
  }

  private async call(accessToken: string, path: string, init: { method?: 'GET' | 'POST'; query?: Record<string, string | number | undefined>; body?: unknown } = {}): Promise<Record<string, unknown>> {
    this.calls++;
    const url = new URL(this.apiBase + path);
    for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GoogleHealthError('network', 'Could not reach Google Health.', 'network');
    }
    if (res.status === 401) throw new GoogleHealthError('auth', 'Google no longer accepts KROK\'s access.', 'HTTP 401');
    if (res.status === 429) throw new GoogleHealthError('rate_limited', 'Google asked KROK to slow down.', 'HTTP 429', parseRetryAfter(res.headers.get('retry-after')));
    if (res.status >= 500) throw new GoogleHealthError('server', 'Google Health is having trouble.', `HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const reason = JSON.stringify(body?.error ?? '');
      if (/ACCOUNT_NOT_LINKED/.test(reason)) throw new GoogleHealthError('not_linked', 'No Google Health account is linked.', 'ACCOUNT_NOT_LINKED');
      if (res.status === 403) {
        // Only a refused or missing permission is the user's to fix; project-side problems (API off, quota) are KROK's.
        if (/RATE_LIMIT|QUOTA|RESOURCE_EXHAUSTED/.test(reason)) throw new GoogleHealthError('rate_limited', 'Google asked KROK to slow down.', 'HTTP 403 quota');
        if (/SERVICE_DISABLED|API_DISABLED|BILLING|CONSUMER_INVALID|PROJECT/.test(reason)) throw new GoogleHealthError('server', 'Google Health is not available for KROK.', 'HTTP 403 project');
        throw new GoogleHealthError('auth', 'Google refused this request.', 'HTTP 403');
      }
      throw new GoogleHealthError('changed', 'Google Health answered in an unexpected way.', `HTTP ${res.status}`);
    }
    if (!body) throw new GoogleHealthError('changed', 'Google Health answered in an unexpected way.', 'non_json');
    return body;
  }

  /** Checks that the Google account has Google Health linked (ACCOUNT_NOT_LINKED otherwise). */
  async identity(accessToken: string): Promise<void> {
    await this.call(accessToken, '/users/me/identity');
  }

  /** One page of a data type's points, newest first. */
  async listPoints(accessToken: string, type: string, filter: string, pageSize: number, pageToken?: string): Promise<GhPage> {
    const body = await this.call(accessToken, `/users/me/dataTypes/${type}/dataPoints`, { query: { filter, pageSize, pageToken } });
    const raw = body.dataPoints ?? [];
    if (!Array.isArray(raw)) throw new GoogleHealthError('changed', 'Google Health answered in an unexpected way.', `${type}: dataPoints`);
    const points = raw.filter((p): p is GhDataPoint => !!p && typeof p === 'object');
    const next = typeof body.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : null;
    return { points, nextPageToken: next };
  }

  /** Daily step totals for local dates [start, end) (at most 90 days per call). */
  async stepsByDay(accessToken: string, startYmd: string, endYmd: string): Promise<GhStepsDay[]> {
    const out: GhStepsDay[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const body = await this.call(accessToken, '/users/me/dataTypes/steps/dataPoints:dailyRollUp', {
        method: 'POST',
        body: { range: { start: civil(startYmd), end: civil(endYmd) }, windowSizeDays: 1, pageSize: 90, ...(pageToken ? { pageToken } : {}) },
      });
      const raw = body.rollupDataPoints ?? [];
      if (!Array.isArray(raw)) throw new GoogleHealthError('changed', 'Google Health answered in an unexpected way.', 'steps: rollupDataPoints');
      for (const r of raw as Record<string, unknown>[]) {
        const day = civilDay(r?.civilStartTime);
        const steps = Number((r?.steps as { countSum?: unknown } | undefined)?.countSum);
        // A window with no steps is not a measured 0 (no device worn, or before the user had one): skip it.
        if (day && Number.isFinite(steps) && steps > 0) out.push({ day, steps });
      }
      pageToken = typeof body.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : undefined;
      if (!pageToken) break;
    }
    return out;
  }
}
