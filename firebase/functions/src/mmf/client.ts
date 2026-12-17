/**
 * MapMyFitness API (v7.1) HTTP client (docs/integrations/plans/mapmyfitness.md).
 *
 * Host rules:
 *  - Authorize uses https://www.mapmyfitness.com/v7.1/oauth2/authorize/ ONLY.
 *  - All API calls use https://api.mapmyfitness.com with trailing '/' and mandatory 'Api-Key: <clientId>' header.
 */
import type { MmfWorkoutPayload } from './convert.js';

export const MMF_AUTHORIZE_URL = 'https://www.mapmyfitness.com/v7.1/oauth2/authorize/';
export const MMF_API_ORIGIN = 'https://api.mapmyfitness.com';
export const MMF_TOKEN_URL = `${MMF_API_ORIGIN}/v7.1/oauth2/access_token/`;
export const MMF_REVOKE_URL = `${MMF_API_ORIGIN}/v7.1/oauth2/connection/`;
export const MMF_WORKOUT_URL = `${MMF_API_ORIGIN}/v7.1/workout/`;

export type MmfErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'bad_request'
  | 'rejected'
  | 'rate_limited'
  | 'unavailable'
  | 'network'
  | 'changed';

export class MmfError extends Error {
  constructor(
    readonly code: MmfErrorCode,
    readonly detail?: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(`MapMyFitness error (${code}${status !== undefined ? `, status=${status}` : ''}${detail ? `, ${detail}` : ''})`);
  }
}

export interface MmfTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  userId: string;
}

export interface MmfRemoteWorkout {
  id: string;
  referenceKey: string | null;
  startMs: number;
  durationSec: number;
}

export interface MmfClient {
  authorizeUrl(params: { clientId: string; redirectUri: string; state: string }): string;
  exchangeCode(params: { clientId: string; clientSecret: string; redirectUri: string; code: string; now?: number }): Promise<MmfTokenSet>;
  refreshToken(params: { clientId: string; clientSecret: string; refreshToken: string; priorUserId: string; now?: number }): Promise<MmfTokenSet>;
  revokeConnection(params: { clientId: string; accessToken: string; userId: string }): Promise<void>;
  listWorkouts(accessToken: string, clientId: string, params: { userId: string; startedAfterIso: string; startedBeforeIso: string }): Promise<MmfRemoteWorkout[]>;
  createWorkout(accessToken: string, clientId: string, payload: MmfWorkoutPayload): Promise<{ kind: 'processed'; remoteId?: string }>;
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

function resolveMmfApiUrl(href: string): string {
  let u: URL;
  try {
    u = new URL(href, MMF_API_ORIGIN);
  } catch {
    throw new MmfError('changed', 'invalid_pagination_url', 200);
  }
  if (u.origin !== MMF_API_ORIGIN) {
    throw new MmfError('changed', 'unexpected_pagination_origin', 200);
  }
  return u.toString();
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

function extractUserId(json: Record<string, unknown>): string | undefined {
  if (typeof json.user_id === 'number' && Number.isFinite(json.user_id)) return String(Math.trunc(json.user_id));
  if (typeof json.user_id === 'string' && json.user_id.trim()) return json.user_id.trim();
  if (typeof json.user_href === 'string') {
    const m = /\/user\/([^/]+)\/?/.exec(json.user_href);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

function parseTokenResponse(
  json: Record<string, unknown> | null,
  nowMs: number,
  priorRefreshToken?: string,
  priorUserId?: string,
): MmfTokenSet {
  if (!json) throw new MmfError('changed', 'non_json_token_response', 200);
  const accessToken = typeof json.access_token === 'string' ? json.access_token.trim() : '';
  if (!accessToken) throw new MmfError('changed', 'missing_access_token', 200);
  const refreshRaw = typeof json.refresh_token === 'string' ? json.refresh_token.trim() : '';
  const refreshToken = refreshRaw || priorRefreshToken || '';
  if (!refreshToken) throw new MmfError('changed', 'missing_refresh_token', 200);
  const userId = extractUserId(json) ?? priorUserId;
  if (!userId) throw new MmfError('changed', 'missing_user_id', 200);
  const rawExpires = typeof json.expires_in === 'number' ? json.expires_in : Number(json.expires_in);
  const expiresSec = Number.isFinite(rawExpires) && rawExpires > 0 ? rawExpires : 5_184_000;
  return {
    accessToken,
    refreshToken,
    expiresAtMs: nowMs + expiresSec * 1000,
    userId,
  };
}

function extractLinkId(obj: Record<string, unknown> | null): string | undefined {
  if (!obj) return undefined;
  const links = obj._links as { self?: { id?: unknown; href?: unknown }[] } | undefined;
  const self = links?.self?.[0];
  if (self && typeof self.id === 'string' && self.id.trim()) return self.id.trim();
  if (self && typeof self.href === 'string') {
    const m = /\/workout\/([^/]+)\/?/.exec(self.href);
    if (m?.[1]) return m[1];
  }
  if (typeof obj.id === 'string' && obj.id.trim()) return obj.id.trim();
  if (typeof obj.id === 'number' && Number.isFinite(obj.id)) return String(Math.trunc(obj.id));
  return undefined;
}

export function createMmfClient(fetchImpl: typeof fetch = fetch, defaultNow: () => number = Date.now): MmfClient {
  async function tokenPost(
    body: URLSearchParams,
    clientId: string,
    isRefresh: boolean,
    nowMs: number,
    priorRefresh?: string,
    priorUserId?: string,
  ): Promise<MmfTokenSet> {
    let res: Response;
    try {
      res = await fetchImpl(MMF_TOKEN_URL, {
        method: 'POST',
        headers: {
          'Api-Key': clientId,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new MmfError('network', 'token_network', 0);
    }
    const json = await readJsonSafe(res);
    if (res.ok) {
      return parseTokenResponse(json, nowMs, priorRefresh, priorUserId);
    }
    const errStr = typeof json?.error === 'string' ? json.error : `http_${res.status}`;
    if (res.status === 400 || res.status === 401) {
      if (isRefresh && (errStr === 'invalid_client' || errStr === 'unauthorized_client')) {
        throw new MmfError('changed', errStr, res.status);
      }
      throw new MmfError(isRefresh ? 'unauthorized' : 'bad_request', errStr, res.status);
    }
    if (res.status === 403) throw new MmfError('forbidden', errStr, res.status);
    if (res.status === 429) {
      throw new MmfError('rate_limited', errStr, res.status, parseRetryAfterMs(res.headers.get('retry-after'), nowMs));
    }
    if (res.status >= 500) throw new MmfError('unavailable', errStr, res.status);
    throw new MmfError('changed', errStr, res.status);
  }

  return {
    authorizeUrl({ clientId, redirectUri, state }) {
      const q = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        state,
      });
      return `${MMF_AUTHORIZE_URL}?${q.toString()}`;
    },

    exchangeCode({ clientId, clientSecret, redirectUri, code, now }) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      });
      return tokenPost(body, clientId, false, now ?? defaultNow());
    },

    refreshToken({ clientId, clientSecret, refreshToken, priorUserId, now }) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      });
      return tokenPost(body, clientId, true, now ?? defaultNow(), refreshToken, priorUserId);
    },

    async revokeConnection({ clientId, accessToken, userId }) {
      const url = `${MMF_REVOKE_URL}?user_id=${encodeURIComponent(userId)}&client_id=${encodeURIComponent(clientId)}`;
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: 'DELETE',
          headers: {
            'Api-Key': clientId,
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new MmfError('network', 'revoke_network', 0);
      }
      if (res.status === 204 || res.ok || res.status === 404) return;
      if (res.status === 401) throw new MmfError('unauthorized', 'revoke_unauthorized', res.status);
      if (res.status === 403) throw new MmfError('forbidden', 'revoke_forbidden', res.status);
      if (res.status === 429) {
        throw new MmfError('rate_limited', 'revoke_rate_limited', res.status, parseRetryAfterMs(res.headers.get('retry-after'), defaultNow()));
      }
      if (res.status >= 500) throw new MmfError('unavailable', `http_${res.status}`, res.status);
      throw new MmfError('changed', `http_${res.status}`, res.status);
    },

    async listWorkouts(accessToken, clientId, { userId, startedAfterIso, startedBeforeIso }) {
      const out: MmfRemoteWorkout[] = [];
      let nextUrl: string | null = `${MMF_WORKOUT_URL}?user=${encodeURIComponent(userId)}&started_after=${encodeURIComponent(startedAfterIso)}&started_before=${encodeURIComponent(startedBeforeIso)}&limit=20`;
      const visited = new Set<string>();
      for (let page = 0; page < 5 && nextUrl; page++) {
        const resolved = resolveMmfApiUrl(nextUrl);
        if (visited.has(resolved)) throw new MmfError('changed', 'pagination_loop', 200);
        visited.add(resolved);

        let res: Response;
        try {
          res = await fetchImpl(resolved, {
            method: 'GET',
            headers: {
              'Api-Key': clientId,
              Authorization: `Bearer ${accessToken}`,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(15_000),
          });
        } catch {
          throw new MmfError('network', 'list_network', 0);
        }
        if (res.status === 401) throw new MmfError('unauthorized', 'http_401', 401);
        if (res.status === 403) throw new MmfError('forbidden', 'http_403', 403);
        if (res.status === 429) {
          throw new MmfError('rate_limited', 'list_rate_limited', 429, parseRetryAfterMs(res.headers.get('retry-after'), defaultNow()));
        }
        if (res.status >= 500) throw new MmfError('unavailable', `http_${res.status}`, res.status);
        if (!res.ok) throw new MmfError('changed', `http_${res.status}`, res.status);

        const json = await readJsonSafe(res);
        if (!json) throw new MmfError('changed', 'non_json_list_response', res.status);
        const embedded = json._embedded as { workouts?: unknown } | undefined;
        if (!embedded || !Array.isArray(embedded.workouts)) {
          throw new MmfError('changed', 'unexpected_list_shape', res.status);
        }
        for (const item of embedded.workouts) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const startStr = typeof r.start_datetime === 'string' ? r.start_datetime : '';
          const parsedStartMs = startStr ? Date.parse(startStr) : Number.NaN;
          const referenceKey = typeof r.reference_key === 'string' && r.reference_key !== 'null' ? r.reference_key : null;
          if (!Number.isFinite(parsedStartMs) && !referenceKey) continue;
          const aggs = r.aggregates as Record<string, unknown> | undefined;
          const rawElapsed = aggs && typeof aggs.elapsed_time_total === 'number' ? aggs.elapsed_time_total : undefined;
          const rawActive = aggs && typeof aggs.active_time_total === 'number' ? aggs.active_time_total : undefined;
          const durSec = Math.max(0, rawElapsed ?? rawActive ?? 0);
          out.push({
            id: extractLinkId(r) ?? `${Number.isFinite(parsedStartMs) ? parsedStartMs : out.length}`,
            referenceKey,
            startMs: parsedStartMs,
            durationSec: durSec,
          });
        }
        const links = json._links as { next?: { href?: unknown }[] } | undefined;
        const nextHref = links?.next?.[0]?.href;
        nextUrl = typeof nextHref === 'string' && nextHref.trim() ? nextHref.trim() : null;
      }
      if (nextUrl) throw new MmfError('changed', 'pagination_limit_exceeded', 200);
      return out;
    },

    async createWorkout(accessToken, clientId, payload) {
      let res: Response;
      try {
        res = await fetchImpl(MMF_WORKOUT_URL, {
          method: 'POST',
          headers: {
            'Api-Key': clientId,
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(25_000),
        });
      } catch {
        throw new MmfError('network', 'upload_network', 0);
      }
      const json = await readJsonSafe(res);
      if (res.status === 200 || res.status === 201) {
        return { kind: 'processed', remoteId: extractLinkId(json) };
      }
      if (res.status === 401) throw new MmfError('unauthorized', 'http_401', 401);
      if (res.status === 403) throw new MmfError('forbidden', 'http_403', 403);
      if (res.status === 400 || res.status === 415 || res.status === 422) {
        throw new MmfError('rejected', `http_${res.status}`, res.status);
      }
      if (res.status === 429) {
        throw new MmfError('rate_limited', 'upload_rate_limited', 429, parseRetryAfterMs(res.headers.get('retry-after'), defaultNow()));
      }
      if (res.status >= 500) throw new MmfError('unavailable', `http_${res.status}`, res.status);
      throw new MmfError('changed', `http_${res.status}`, res.status);
    },
  };
}
