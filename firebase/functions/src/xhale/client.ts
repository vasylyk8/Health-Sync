/**
 * Train xHale Athlete API client (docs/integrations/plans/xhale.md).
 * Docs: https://trainxhale.com/api/docs/ and https://trainxhale.com/api/docs/oauth/
 */

export const XHALE_AUTHORIZE_URL = 'https://trainxhale.com/api/oauth/authorize/';
export const XHALE_TOKEN_URL = 'https://trainxhale.com/api/oauth/token/';
export const XHALE_REVOKE_URL = 'https://trainxhale.com/api/oauth/revoke-token/';
export const XHALE_UPLOAD_URL = 'https://trainxhale.com/api/uploads/';
export const XHALE_SCOPES = ['write', 'upload'] as const;
export const XHALE_SCOPE = XHALE_SCOPES.join(' ');

export type XhaleErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'bad_request'
  | 'rejected'
  | 'rate_limited'
  | 'unavailable'
  | 'network'
  | 'changed';

export class XhaleError extends Error {
  constructor(
    readonly code: XhaleErrorCode,
    readonly detail?: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(`Train xHale error (${code}${status !== undefined ? `, status=${status}` : ''}${detail ? `, ${detail}` : ''})`);
  }
}

export interface XhaleTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  scope?: string;
}

export interface XhaleUploadOutcome {
  kind: 'processed' | 'duplicate';
  remoteId?: string;
}

export interface XhaleClient {
  authorizeUrl(params: { clientId: string; redirectUri: string; state: string }): string;
  exchangeCode(params: { clientId: string; clientSecret: string; redirectUri: string; code: string; now?: number }): Promise<XhaleTokenSet>;
  refreshToken(params: { clientId: string; clientSecret: string; refreshToken: string; now?: number }): Promise<XhaleTokenSet>;
  revokeToken(params: { clientId: string; clientSecret: string; token: string; tokenTypeHint?: 'refresh_token' | 'access_token' }): Promise<void>;
  uploadFit(accessToken: string, fit: Buffer, filename?: string): Promise<XhaleUploadOutcome>;
}

export function hasRequiredXhaleScopes(scope: string): boolean {
  const granted = new Set(
    scope
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean),
  );
  if (granted.size === 0) return false;
  return XHALE_SCOPES.every((s) => granted.has(s));
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

export function parseRetryAfterMs(header: string | null, nowMs: number): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(3_600_000, Math.max(1_000, Math.round(seconds * 1000)));
  }
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts) && ts > nowMs) {
    return Math.min(3_600_000, Math.max(1_000, ts - nowMs));
  }
  return undefined;
}

async function readJsonSafe(res: Response): Promise<Record<string, unknown> | null> {
  const text = await res.text().catch(() => '');
  if (!text.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseTokenResponse(json: Record<string, unknown> | null, nowMs: number, fallbackRefreshToken?: string): XhaleTokenSet {
  if (!json) throw new XhaleError('changed', 'non_json_token_response', 200);
  const accessToken = typeof json.access_token === 'string' ? json.access_token.trim() : '';
  if (!accessToken) throw new XhaleError('changed', 'missing_access_token', 200);
  const refreshRaw = typeof json.refresh_token === 'string' ? json.refresh_token.trim() : '';
  const refreshToken = refreshRaw || fallbackRefreshToken || '';
  if (!refreshToken) throw new XhaleError('changed', 'missing_refresh_token', 200);
  const expiresIn = typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) && json.expires_in > 0
    ? json.expires_in
    : 3600;
  const scope = typeof json.scope === 'string' ? json.scope.trim() : undefined;
  return {
    accessToken,
    refreshToken,
    expiresAtMs: nowMs + Math.round(expiresIn * 1000),
    ...(scope !== undefined ? { scope } : {}),
  };
}

function mapTokenHttpError(status: number, body: Record<string, unknown> | null, retryAfterMs?: number): XhaleError {
  const oauthErr = typeof body?.error === 'string' ? body.error : undefined;
  if (status === 401) return new XhaleError('unauthorized', oauthErr, status);
  if (status === 403) return new XhaleError('forbidden', oauthErr, status);
  if (status === 429) return new XhaleError('rate_limited', oauthErr, status, retryAfterMs);
  if (status === 400 || status === 422) return new XhaleError('bad_request', oauthErr, status);
  if (status >= 500) return new XhaleError('unavailable', oauthErr, status);
  return new XhaleError('changed', oauthErr, status);
}

function extractRemoteId(json: Record<string, unknown> | null): string | undefined {
  if (!json) return undefined;
  const raw = json.id ?? json.upload_id;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return undefined;
}

export function createXhaleClient(
  fetchImpl: typeof fetch = fetch,
  defaultNow: () => number = Date.now,
): XhaleClient {
  return {
    authorizeUrl({ clientId, redirectUri, state }) {
      const url = new URL(XHALE_AUTHORIZE_URL);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('scope', XHALE_SCOPE);
      url.searchParams.set('state', state);
      return url.toString();
    },

    async exchangeCode({ clientId, clientSecret, redirectUri, code, now = defaultNow() }) {
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      });
      let res: Response;
      try {
        res = await fetchImpl(XHALE_TOKEN_URL, {
          method: 'POST',
          headers: {
            Authorization: basicAuthHeader(clientId, clientSecret),
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: form.toString(),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new XhaleError('network', 'token_exchange_network', 0);
      }
      const json = await readJsonSafe(res);
      if (!res.ok) throw mapTokenHttpError(res.status, json, parseRetryAfterMs(res.headers.get('retry-after'), now));
      return parseTokenResponse(json, now);
    },

    async refreshToken({ clientId, clientSecret, refreshToken, now = defaultNow() }) {
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      let res: Response;
      try {
        res = await fetchImpl(XHALE_TOKEN_URL, {
          method: 'POST',
          headers: {
            Authorization: basicAuthHeader(clientId, clientSecret),
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: form.toString(),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new XhaleError('network', 'token_refresh_network', 0);
      }
      const json = await readJsonSafe(res);
      if (!res.ok) throw mapTokenHttpError(res.status, json, parseRetryAfterMs(res.headers.get('retry-after'), now));
      return parseTokenResponse(json, now, refreshToken);
    },

    async revokeToken({ clientId, clientSecret, token, tokenTypeHint = 'refresh_token' }) {
      const form = new URLSearchParams({
        token,
        token_type_hint: tokenTypeHint,
      });
      let res: Response;
      try {
        res = await fetchImpl(XHALE_REVOKE_URL, {
          method: 'POST',
          headers: {
            Authorization: basicAuthHeader(clientId, clientSecret),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new XhaleError('network', 'revoke_network', 0);
      }
      if (res.ok || res.status === 204) return;
      if (res.status === 400 || res.status === 404) throw new XhaleError('bad_request', `http_${res.status}`, res.status);
      if (res.status === 401) throw new XhaleError('unauthorized', 'revoke_unauthorized', res.status);
      if (res.status === 403) throw new XhaleError('forbidden', 'revoke_forbidden', res.status);
      if (res.status === 429) {
        throw new XhaleError('rate_limited', 'revoke_rate_limited', res.status, parseRetryAfterMs(res.headers.get('retry-after'), defaultNow()));
      }
      if (res.status >= 500) throw new XhaleError('unavailable', `http_${res.status}`, res.status);
      throw new XhaleError('changed', `http_${res.status}`, res.status);
    },

    async uploadFit(accessToken, fit, filename = 'workout.fit') {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(fit)], { type: 'application/octet-stream' }), filename);
      let res: Response;
      try {
        res = await fetchImpl(XHALE_UPLOAD_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
          body: form,
          signal: AbortSignal.timeout(25_000),
        });
      } catch {
        throw new XhaleError('network', 'upload_network', 0);
      }
      if (res.status === 201) {
        const json = await readJsonSafe(res);
        const remoteId = extractRemoteId(json);
        return { kind: 'processed', ...(remoteId ? { remoteId } : {}) };
      }
      if (res.status === 200) {
        const json = await readJsonSafe(res);
        const remoteId = extractRemoteId(json);
        return { kind: 'duplicate', ...(remoteId ? { remoteId } : {}) };
      }
      if (res.status === 401) throw new XhaleError('unauthorized', 'http_401', 401);
      if (res.status === 403) throw new XhaleError('forbidden', 'http_403', 403);
      if (res.status === 429) {
        throw new XhaleError('rate_limited', 'http_429', 429, parseRetryAfterMs(res.headers.get('retry-after'), defaultNow()));
      }
      if (res.status === 400 || res.status === 415 || res.status === 422) {
        throw new XhaleError('rejected', `http_${res.status}`, res.status);
      }
      if (res.status >= 500) throw new XhaleError('unavailable', `http_${res.status}`, res.status);
      throw new XhaleError('changed', `http_${res.status}`, res.status);
    },
  };
}
