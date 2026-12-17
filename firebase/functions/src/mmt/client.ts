/**
 * Map My Tracks API (v3) client (docs/integrations/plans/map-my-tracks.md).
 * Docs: https://github.com/MapMyTracks/api-v3
 */

export const MMT_AUTHORIZE_URL = 'https://www.mapmytracks.com/api3/oauth/authorize';
export const MMT_TOKEN_URL = 'https://www.mapmytracks.com/api3/oauth/token';
export const MMT_REVOKE_URL = 'https://www.mapmytracks.com/api3/oauth/revoke';
export const MMT_UPLOAD_URL = 'https://www.mapmytracks.com/api3/uploadActivity';

export const MMT_ACTIVITY_TYPES = new Set([
  'canoeing',
  'cross country skiing',
  'cycling',
  'driving',
  'enduro',
  'flying',
  'gliding',
  'hand cycling',
  'hang gliding',
  'hiking',
  'horse riding',
  'hot air ballooning',
  'indoor cycling',
  'inline skating',
  'jet skiing',
  'kayaking',
  'kiteboarding',
  'miscellaneous',
  'motor racing',
  'motorcycling',
  'mountain biking',
  'mountaineering',
  'nordic walking',
  'off road driving',
  'orienteering',
  'paragliding',
  'powerboating',
  'rowing',
  'running',
  'sailing',
  'sea kayaking',
  'snowshoeing',
  'skateboarding',
  'skating',
  'skiing',
  'snowboarding',
  'stand up paddle boarding',
  'swimming',
  'walking',
  'wheelchair',
  'windsurfing',
]);

export function mapActivityType(actName: string, indoor: boolean): string {
  const n = actName.trim().toLowerCase();
  if (n === 'running') return 'running';
  if (n === 'cycling') return indoor ? 'indoor cycling' : 'cycling';
  if (n === 'hand cycling') return 'hand cycling';
  if (n === 'walking') return 'walking';
  if (n === 'hiking') return 'hiking';
  if (n === 'climbing' || n === 'mountaineering') return 'mountaineering';
  if (n === 'swimming') return 'swimming';
  if (n === 'rowing') return 'rowing';
  if (n === 'cross country skiing') return 'cross country skiing';
  if (n === 'downhill skiing' || n === 'skiing') return 'skiing';
  if (n === 'snowboarding') return 'snowboarding';
  if (n === 'snowshoeing') return 'snowshoeing';
  if (n === 'skating sports' || n === 'skating') return 'skating';
  if (n === 'skateboarding') return 'skateboarding';
  if (n === 'paddle sports' || n === 'canoeing') return 'canoeing';
  if (n === 'stand up paddle' || n === 'paddleboarding') return 'stand up paddle boarding';
  if (n === 'kayaking') return 'kayaking';
  if (n === 'sailing') return 'sailing';
  if (n === 'wheelchair walk pace' || n === 'wheelchair run pace') return 'wheelchair';
  return 'miscellaneous';
}

export type MmtErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'bad_request'
  | 'rejected'
  | 'rate_limited'
  | 'unavailable'
  | 'network'
  | 'changed';

export class MmtError extends Error {
  constructor(
    readonly code: MmtErrorCode,
    readonly detail?: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(`Map My Tracks error (${code}${status !== undefined ? `, status=${status}` : ''}${detail ? `, ${detail}` : ''})`);
  }
}

export interface MmtTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
}

export interface MmtUploadOutcome {
  kind: 'processed' | 'duplicate';
  remoteId?: string;
}

export interface MmtClient {
  authorizeUrl(params: { clientId: string; redirectUri: string; state: string }): string;
  exchangeCode(params: { clientId: string; clientSecret: string; redirectUri: string; code: string; now?: number }): Promise<MmtTokenSet>;
  refreshToken(params: { clientId: string; clientSecret: string; refreshToken: string; now?: number }): Promise<MmtTokenSet>;
  revokeToken(params: { clientId: string; clientSecret: string; token: string; tokenTypeHint?: 'refresh_token' | 'access_token' }): Promise<void>;
  uploadActivity(accessToken: string, fit: Buffer, opts: { activityType: string; filename?: string; activityName?: string }): Promise<MmtUploadOutcome>;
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

function parseTokenResponse(json: Record<string, unknown> | null, nowMs: number, requireNewRefresh: boolean): MmtTokenSet {
  if (!json) throw new MmtError('changed', 'non_json_token_response', 200);
  const accessToken = typeof json.access_token === 'string' ? json.access_token.trim() : '';
  if (!accessToken) throw new MmtError('changed', 'missing_access_token', 200);
  const refreshToken = typeof json.refresh_token === 'string' ? json.refresh_token.trim() : '';
  // Map My Tracks API v3 rotates single-use refresh tokens with zero grace; if a refresh omits a new token, require reconnect.
  if (requireNewRefresh && !refreshToken) {
    throw new MmtError('unauthorized', 'missing_rotated_refresh_token', 200);
  }
  const rawExpires = typeof json.expires_in === 'number' ? json.expires_in : Number(json.expires_in);
  const expiresSec = Number.isFinite(rawExpires) && rawExpires > 0 ? rawExpires : 3600;
  return {
    accessToken,
    refreshToken,
    expiresAtMs: nowMs + expiresSec * 1000,
  };
}

function extractActivityId(json: Record<string, unknown> | null): string | undefined {
  if (!json) return undefined;
  const v = json.activity_id;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return String(Math.trunc(v));
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return v.trim();
  return undefined;
}

export function createMmtClient(fetchImpl: typeof fetch = fetch, defaultNow: () => number = Date.now): MmtClient {
  async function tokenPost(params: URLSearchParams, clientId: string, clientSecret: string, isRefresh: boolean, nowMs: number): Promise<MmtTokenSet> {
    let res: Response;
    try {
      res = await fetchImpl(MMT_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: basicAuthHeader(clientId, clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: params.toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new MmtError('network', 'token_network', 0);
    }
    if (res.ok) {
      const json = await readJsonSafe(res);
      return parseTokenResponse(json, nowMs, isRefresh);
    }
    const json = await readJsonSafe(res);
    const errStr = typeof json?.error === 'string' ? json.error : `http_${res.status}`;
    if (res.status === 400 || res.status === 401) {
      throw new MmtError(isRefresh ? 'unauthorized' : 'bad_request', errStr, res.status);
    }
    if (res.status === 403) throw new MmtError('forbidden', errStr, res.status);
    if (res.status === 429) {
      throw new MmtError('rate_limited', errStr, res.status, parseRetryAfterMs(res.headers.get('retry-after'), nowMs));
    }
    if (res.status >= 500) throw new MmtError('unavailable', errStr, res.status);
    throw new MmtError('changed', errStr, res.status);
  }

  return {
    authorizeUrl({ clientId, redirectUri, state }) {
      const q = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        state,
      });
      return `${MMT_AUTHORIZE_URL}?${q.toString()}`;
    },

    exchangeCode({ clientId, clientSecret, redirectUri, code, now }) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code,
      });
      return tokenPost(body, clientId, clientSecret, false, now ?? defaultNow());
    },

    refreshToken({ clientId, clientSecret, refreshToken, now }) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      return tokenPost(body, clientId, clientSecret, true, now ?? defaultNow());
    },

    async revokeToken({ clientId, clientSecret, token, tokenTypeHint }) {
      const body = new URLSearchParams({ token });
      if (tokenTypeHint) body.set('token_type_hint', tokenTypeHint);
      let res: Response;
      try {
        res = await fetchImpl(MMT_REVOKE_URL, {
          method: 'POST',
          headers: {
            Authorization: basicAuthHeader(clientId, clientSecret),
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: body.toString(),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new MmtError('network', 'revoke_network', 0);
      }
      if (res.ok || res.status === 204) return;
      if (res.status === 400 || res.status === 404) throw new MmtError('bad_request', `http_${res.status}`, res.status);
      if (res.status === 401) throw new MmtError('unauthorized', 'revoke_unauthorized', res.status);
      if (res.status === 403) throw new MmtError('forbidden', 'revoke_forbidden', res.status);
      if (res.status === 429) {
        throw new MmtError('rate_limited', 'revoke_rate_limited', res.status, parseRetryAfterMs(res.headers.get('retry-after'), defaultNow()));
      }
      if (res.status >= 500) throw new MmtError('unavailable', `http_${res.status}`, res.status);
      throw new MmtError('changed', `http_${res.status}`, res.status);
    },

    async uploadActivity(accessToken, fit, opts) {
      const form = new FormData();
      form.append('status', 'private');
      form.append('activity_type', MMT_ACTIVITY_TYPES.has(opts.activityType) ? opts.activityType : 'miscellaneous');
      form.append('file', new Blob([new Uint8Array(fit)], { type: 'application/octet-stream' }), opts.filename ?? 'workout.fit');
      if (opts.activityName) form.append('activity_name', opts.activityName);

      let res: Response;
      try {
        res = await fetchImpl(MMT_UPLOAD_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
          body: form,
          signal: AbortSignal.timeout(25_000),
        });
      } catch {
        throw new MmtError('network', 'upload_network', 0);
      }

      const json = await readJsonSafe(res);
      if (res.status === 200 || res.status === 201) {
        const err = typeof json?.error === 'string' ? json.error.trim() : '';
        if (err) {
          if (/^(INVALID_TOKEN|UNAUTHORIZED|EXPIRED_TOKEN)/i.test(err)) throw new MmtError('unauthorized', err, res.status);
          if (/^(FORBIDDEN|ACCESS_DENIED|REVOKED)/i.test(err)) throw new MmtError('forbidden', err, res.status);
          throw new MmtError('rejected', err, res.status);
        }
        const statusText = typeof json?.status === 'string' ? json.status : '';
        const remoteId = extractActivityId(json);
        if (/(exist|duplicate)/i.test(statusText)) {
          return { kind: 'duplicate', ...(remoteId ? { remoteId } : {}) };
        }
        if (remoteId) return { kind: 'processed', remoteId };
        throw new MmtError('changed', 'missing_activity_id', res.status);
      }
      if (res.status === 401) throw new MmtError('unauthorized', 'http_401', 401);
      if (res.status === 403) {
        const errCode = typeof json?.error === 'string' ? json.error.trim() : '';
        if (/^(INVALID_TOKEN|UNAUTHORIZED|EXPIRED_TOKEN)/i.test(errCode)) {
          throw new MmtError('unauthorized', errCode, 403);
        }
        if (/^(FORBIDDEN|ACCESS_DENIED|REVOKED)/i.test(errCode)) {
          throw new MmtError('forbidden', errCode, 403);
        }
        // Map My Tracks v3 returns HTTP 403 for parameter/file errors ({"function":"uploadActivity","error":"INVALID_PARAMENTER",...})
        const isUploadValidation = json?.function === 'uploadActivity' || /^(INVALID_|FILE_|UNSUPPORTED_|MISSING_)/i.test(errCode);
        if (isUploadValidation) {
          throw new MmtError('rejected', errCode || 'upload_403', 403);
        }
        throw new MmtError('forbidden', errCode || 'http_403', 403);
      }
      if (res.status === 400 || res.status === 415 || res.status === 422) {
        throw new MmtError('rejected', typeof json?.error === 'string' ? json.error : `http_${res.status}`, res.status);
      }
      if (res.status === 429) {
        throw new MmtError('rate_limited', 'upload_rate_limited', 429, parseRetryAfterMs(res.headers.get('retry-after'), defaultNow()));
      }
      if (res.status >= 500) throw new MmtError('unavailable', `http_${res.status}`, res.status);
      throw new MmtError('changed', `http_${res.status}`, res.status);
    },
  };
}
