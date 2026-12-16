/**
 * Xert Online API v2.1 client (https://www.xertonline.com/API.html).
 * Push-only: OAuth 2.0 Authorization Code (scope `activities:write`), token refresh/revoke,
 * multipart FIT upload (`POST /oauth/v2/upload` with `external_id` idempotency), and upload status poll.
 * Never logs tokens, secrets, or workout values.
 */

export const XERT_AUTHORIZE_URL = 'https://www.xertonline.com/oauth/authorize';
export const XERT_TOKEN_URL = 'https://www.xertonline.com/oauth/token';
export const XERT_REVOKE_URL = 'https://www.xertonline.com/oauth/revoke';
export const XERT_API_BASE = 'https://www.xertonline.com/oauth/v2';
export const XERT_SCOPE = 'activities:write';

export type XertErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'conflict'
  | 'rejected'
  | 'rate_limited'
  | 'server'
  | 'network'
  | 'changed';

export class XertError extends Error {
  constructor(
    public readonly code: XertErrorCode,
    message: string,
    public readonly detail?: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'XertError';
  }
}

export interface XertTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  scope: string;
}

export interface XertUploadStatus {
  path: string;
  url: string | null;
  status: 'completed' | 'duplicate' | 'failed' | 'pending';
  reason: string | null;
}

export interface XertClient {
  authorizeUrl(opts: { clientId: string; redirectUri: string; state: string }): string;
  exchangeCode(opts: { clientId: string; clientSecret: string; code: string; redirectUri: string; now: number }): Promise<XertTokenSet>;
  refreshToken(opts: { clientId: string; clientSecret: string; refreshToken: string; now: number }): Promise<XertTokenSet>;
  revokeToken(opts: { clientId: string; clientSecret: string; refreshToken: string }): Promise<void>;
  uploadFit(accessToken: string, fit: Buffer, opts: { externalId: string; name: string }): Promise<XertUploadStatus>;
  uploadStatus(accessToken: string, path: string): Promise<XertUploadStatus>;
}

const TIMEOUT_MS = 25_000;

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 3_600_000);
  return undefined;
}

function parseUploadStatus(raw: unknown): XertUploadStatus {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  const act = obj?.activity && typeof obj.activity === 'object' ? obj.activity as Record<string, unknown> : obj;
  if (!act || typeof act.path !== 'string' || !act.path) {
    throw new XertError('changed', 'Unexpected Xert upload response shape.');
  }
  const st = typeof act.status === 'string' ? act.status.toLowerCase() : 'pending';
  const status: XertUploadStatus['status'] =
    st === 'completed' ? 'completed' : st === 'duplicate' ? 'duplicate' : st === 'failed' ? 'failed' : 'pending';
  return {
    path: act.path,
    url: typeof act.url === 'string' ? act.url : null,
    status,
    reason: typeof act.reason === 'string' ? act.reason : typeof act.message === 'string' ? act.message : null,
  };
}

function parseTokenResponse(raw: unknown, now: number, fallbackRefresh?: string): XertTokenSet {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!obj || typeof obj.access_token !== 'string' || !obj.access_token) {
    throw new XertError('changed', 'Unexpected Xert token response.');
  }
  const refresh = typeof obj.refresh_token === 'string' && obj.refresh_token ? obj.refresh_token : fallbackRefresh ?? '';
  if (!refresh) throw new XertError('changed', 'Xert token response missing refresh_token.');
  const expiresIn = typeof obj.expires_in === 'number' && Number.isFinite(obj.expires_in) ? obj.expires_in : 3600;
  return {
    accessToken: obj.access_token,
    refreshToken: refresh,
    expiresAtMs: now + expiresIn * 1000,
    scope: typeof obj.scope === 'string' ? obj.scope : XERT_SCOPE,
  };
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 200) }; }
}

function mapHttpError(status: number, body: unknown, retryAfter: string | null): XertError {
  const obj = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const errCode = typeof obj.error === 'string' ? obj.error : undefined;
  if (status === 401) return new XertError('unauthorized', 'Xert token unauthorized.', errCode);
  if (status === 403) return new XertError('forbidden', 'Xert access forbidden or subscription required.', errCode);
  if (status === 409) return new XertError('conflict', 'Xert upload already in progress.', errCode);
  if (status === 429) return new XertError('rate_limited', 'Xert rate limit reached.', errCode, parseRetryAfterMs(retryAfter));
  if (status === 400 || status === 422) return new XertError('rejected', 'Xert rejected the request or FIT file.', errCode);
  return new XertError('server', `Xert returned HTTP ${status}.`, errCode);
}

export function createXertClient(fetchImpl: typeof fetch = fetch): XertClient {
  async function request(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch {
      throw new XertError('network', 'Network error talking to Xert.');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    authorizeUrl({ clientId, redirectUri, state }) {
      const q = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: XERT_SCOPE,
        state,
      });
      return `${XERT_AUTHORIZE_URL}?${q.toString()}`;
    },

    async exchangeCode({ clientId, clientSecret, code, redirectUri, now }) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      });
      const res = await request(XERT_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: basicAuth(clientId, clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
      const json = await readJson(res);
      if (!res.ok) throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      return parseTokenResponse(json, now);
    },

    async refreshToken({ clientId, clientSecret, refreshToken, now }) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      const res = await request(XERT_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: basicAuth(clientId, clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
      const json = await readJson(res);
      if (!res.ok) {
        if (res.status === 400) {
          const obj = json && typeof json === 'object' ? json as Record<string, unknown> : {};
          throw new XertError('unauthorized', 'Xert refresh token rejected.', typeof obj.error === 'string' ? obj.error : 'invalid_grant');
        }
        throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      }
      return parseTokenResponse(json, now, refreshToken);
    },

    async revokeToken({ clientId, clientSecret, refreshToken }) {
      const body = new URLSearchParams({
        token: refreshToken,
        token_type_hint: 'refresh_token',
      });
      const res = await request(XERT_REVOKE_URL, {
        method: 'POST',
        headers: {
          Authorization: basicAuth(clientId, clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
      if (res.ok || res.status === 400) return;
      const json = await readJson(res);
      throw mapHttpError(res.status, json, res.headers.get('retry-after'));
    },

    async uploadFit(accessToken, fit, { externalId, name }) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(fit)], { type: 'application/vnd.ant.fit' }), `${externalId}.fit`);
      form.append('name', name);
      form.append('external_id', externalId);
      const res = await request(`${XERT_API_BASE}/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        body: form,
      });
      const json = await readJson(res);
      if (!res.ok) throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      return parseUploadStatus(json);
    },

    async uploadStatus(accessToken, path) {
      const res = await request(`${XERT_API_BASE}/upload/${encodeURIComponent(path)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });
      const json = await readJson(res);
      if (!res.ok) throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      return parseUploadStatus(json);
    },
  };
}
