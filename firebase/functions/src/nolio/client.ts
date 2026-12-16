/**
 * Nolio API v2 client (https://www.nolio.io/api/v2/docs/, https://www.nolio.io/api/v2/openapi.json).
 * Push-only: OAuth 2.0 Authorization Code + PKCE (scopes `real:read real:write`), token refresh/deauthorize,
 * pre-upload overlap read (`GET /api/v2/real/trainings/` + `GET /api/v2/real/competitions/`),
 * and base64 FIT import (`POST /api/v2/real/trainings/import/`).
 * Every API v2 path ends with `/` (missing trailing slash returns 404).
 * Never logs tokens, secrets, or workout values.
 */

export const NOLIO_AUTHORIZE_URL = 'https://www.nolio.io/api/authorize/';
export const NOLIO_TOKEN_URL = 'https://www.nolio.io/api/token/';
export const NOLIO_DEAUTHORIZE_URL = 'https://www.nolio.io/api/deauthorize/';
export const NOLIO_API_BASE = 'https://www.nolio.io/api/v2';
export const NOLIO_SCOPES = ['real:read', 'real:write'] as const;
export const NOLIO_SCOPE = NOLIO_SCOPES.join(' ');

export type NolioErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'rejected'
  | 'rate_limited'
  | 'server'
  | 'network'
  | 'changed';

export class NolioError extends Error {
  constructor(
    public readonly code: NolioErrorCode,
    message: string,
    public readonly detail?: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'NolioError';
  }
}

export interface NolioTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  scope: string;
}

export interface NolioExistingEvent {
  id: string;
  dateStart: string;
  hourStart: string | null;
  durationSec: number | null;
}

export interface NolioClient {
  authorizeUrl(opts: { clientId: string; redirectUri: string; state: string; codeChallenge: string }): string;
  exchangeCode(opts: { clientId: string; clientSecret: string; code: string; redirectUri: string; codeVerifier: string; now: number }): Promise<NolioTokenSet>;
  refreshToken(opts: { clientId: string; clientSecret: string; refreshToken: string; now: number }): Promise<NolioTokenSet>;
  revokeToken(accessToken: string): Promise<void>;
  listRealizedEvents(accessToken: string, fromDate: string, toDate: string): Promise<NolioExistingEvent[]>;
  importFit(accessToken: string, fit: Buffer, opts: { title: string }): Promise<void>;
}

const TIMEOUT_MS = 25_000;
const MAX_PAGES = 10;

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 3_600_000);
  return undefined;
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 200) }; }
}

function errorCodeFrom(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const obj = body as Record<string, unknown>;
  if (obj.error && typeof obj.error === 'object') {
    const inner = obj.error as Record<string, unknown>;
    if (typeof inner.code === 'string') return inner.code;
  }
  if (typeof obj.error === 'string') return obj.error;
  return undefined;
}

function mapHttpError(status: number, body: unknown, retryAfter: string | null): NolioError {
  const errCode = errorCodeFrom(body);
  if (status === 401) return new NolioError('unauthorized', 'Nolio token unauthorized.', errCode);
  if (status === 403) return new NolioError('forbidden', 'Nolio access forbidden or missing scope.', errCode);
  if (status === 429) return new NolioError('rate_limited', 'Nolio rate limit reached.', errCode, parseRetryAfterMs(retryAfter));
  if (status === 400 || status === 422) return new NolioError('rejected', 'Nolio rejected the request or FIT file.', errCode);
  return new NolioError('server', `Nolio returned HTTP ${status}.`, errCode);
}

function parseTokenResponse(raw: unknown, now: number): NolioTokenSet {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!obj || typeof obj.access_token !== 'string' || !obj.access_token) {
    throw new NolioError('changed', 'Unexpected Nolio token response.');
  }
  if (typeof obj.refresh_token !== 'string' || !obj.refresh_token) {
    throw new NolioError('changed', 'Nolio token response missing refresh_token.');
  }
  const expiresIn = typeof obj.expires_in === 'number' && Number.isFinite(obj.expires_in) ? obj.expires_in : 86_400;
  return {
    accessToken: obj.access_token,
    refreshToken: obj.refresh_token,
    expiresAtMs: now + expiresIn * 1000,
    scope: typeof obj.scope === 'string' ? obj.scope : '',
  };
}

function toDurationSeconds(raw: unknown): number | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = raw as Record<string, unknown>;
  if (typeof q.value !== 'number' || !Number.isFinite(q.value) || q.value < 0) return null;
  const unit = typeof q.unit === 'string' ? q.unit : 's';
  if (unit === 'min') return q.value * 60;
  if (unit === 'h') return q.value * 3600;
  return q.value;
}

function parseEventRows(raw: unknown): { rows: NolioExistingEvent[]; hasMore: boolean; lastId: string | null } {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!obj || !Array.isArray(obj.data)) {
    throw new NolioError('changed', 'Unexpected Nolio realized events response shape.');
  }
  const rows: NolioExistingEvent[] = [];
  let lastId: string | null = null;
  for (const item of obj.data) {
    if (!item || typeof item !== 'object') {
      throw new NolioError('changed', 'Unexpected Nolio realized event item shape.');
    }
    const row = item as Record<string, unknown>;
    const rawId = typeof row.id === 'string' && row.id
      ? row.id
      : typeof row.id === 'number' && Number.isFinite(row.id)
        ? String(row.id)
        : null;
    if (!rawId || typeof row.date_start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date_start)) {
      throw new NolioError('changed', 'Unexpected Nolio realized event row fields.');
    }
    lastId = rawId;
    rows.push({
      id: rawId,
      dateStart: row.date_start,
      hourStart: typeof row.hour_start === 'string' && row.hour_start ? row.hour_start : null,
      durationSec: toDurationSeconds(row.duration),
    });
  }
  return { rows, hasMore: obj.has_more === true, lastId };
}

export function hasRequiredNolioScopes(scope: string): boolean {
  if (!scope.trim()) return false;
  const granted = new Set(scope.trim().split(/[\s,]+/));
  return NOLIO_SCOPES.every((s) => granted.has(s));
}

export function createNolioClient(fetchImpl: typeof fetch = fetch): NolioClient {
  async function request(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch {
      throw new NolioError('network', 'Network error talking to Nolio.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function listEndpoint(accessToken: string, endpoint: string, fromDate: string, toDate: string): Promise<NolioExistingEvent[]> {
    const out: NolioExistingEvent[] = [];
    let startingAfter: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({
        date_from: fromDate,
        date_to: toDate,
        fields: 'id,date_start,hour_start,duration',
        limit: '100',
      });
      if (startingAfter) q.set('starting_after', startingAfter);
      const res = await request(`${NOLIO_API_BASE}/${endpoint}/?${q.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
      const body = await readBody(res);
      if (!res.ok) throw mapHttpError(res.status, body, res.headers.get('retry-after'));
      const parsed = parseEventRows(body);
      out.push(...parsed.rows);
      if (!parsed.hasMore) return out;
      if (!parsed.lastId) throw new NolioError('changed', 'Nolio events response missing cursor for next page.');
      startingAfter = parsed.lastId;
    }
    throw new NolioError('changed', 'Too many Nolio realized events in overlap window.');
  }

  return {
    authorizeUrl({ clientId, redirectUri, state, codeChallenge }) {
      const q = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: NOLIO_SCOPE,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return `${NOLIO_AUTHORIZE_URL}?${q.toString()}`;
    },

    async exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier, now }) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });
      const res = await request(NOLIO_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: basicAuth(clientId, clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
      const json = await readBody(res);
      if (!res.ok) throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      return parseTokenResponse(json, now);
    },

    async refreshToken({ clientId, clientSecret, refreshToken, now }) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      const res = await request(NOLIO_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: basicAuth(clientId, clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
      const json = await readBody(res);
      if (!res.ok) {
        if (res.status === 400) {
          throw new NolioError('unauthorized', 'Nolio refresh token rejected.', errorCodeFrom(json) ?? 'invalid_grant');
        }
        throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      }
      return parseTokenResponse(json, now);
    },

    async revokeToken(accessToken) {
      const res = await request(NOLIO_DEAUTHORIZE_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
      if (res.ok || res.status === 400 || res.status === 401) return;
      const json = await readBody(res);
      throw mapHttpError(res.status, json, res.headers.get('retry-after'));
    },

    async listRealizedEvents(accessToken, fromDate, toDate) {
      const [trainings, competitions] = await Promise.all([
        listEndpoint(accessToken, 'real/trainings', fromDate, toDate),
        listEndpoint(accessToken, 'real/competitions', fromDate, toDate),
      ]);
      return [...trainings, ...competitions];
    },

    async importFit(accessToken, fit, { title }) {
      const res = await request(`${NOLIO_API_BASE}/real/trainings/import/`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          format: 'fit',
          data: fit.toString('base64'),
          title,
        }),
      });
      if (res.status === 202 || res.ok) return;
      const body = await readBody(res);
      throw mapHttpError(res.status, body, res.headers.get('retry-after'));
    },
  };
}
