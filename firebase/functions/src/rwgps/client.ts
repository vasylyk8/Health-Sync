/**
 * Ride with GPS API v1 client (https://ridewithgps.com/api/v1/doc).
 * Push-only: official OAuth 2.0 Authorization Code (`POST /oauth/token.json`, `POST /oauth/revoke.json`),
 * multipart FIT upload (`POST /api/v1/trips.json`), and task polling (`GET /api/v1/tasks/{id}.json`).
 * Never logs tokens, secrets, or workout values.
 */

export const RWGPS_AUTHORIZE_URL = 'https://ridewithgps.com/oauth/authorize';
export const RWGPS_TOKEN_URL = 'https://ridewithgps.com/oauth/token.json';
export const RWGPS_REVOKE_URL = 'https://ridewithgps.com/oauth/revoke.json';
export const RWGPS_API_BASE = 'https://ridewithgps.com/api/v1';

export type RwgpsErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'rejected'
  | 'rate_limited'
  | 'server'
  | 'network'
  | 'changed';

export class RwgpsError extends Error {
  constructor(
    public readonly code: RwgpsErrorCode,
    message: string,
    public readonly detail?: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'RwgpsError';
  }
}

export interface RwgpsTokenSet {
  accessToken: string;
  scope: string;
}

export interface RwgpsTaskStatus {
  id: number;
  status: 'pending' | 'completed';
  tripId: number | null;
  duplicate: boolean;
  errorCode: string | null;
}

export interface RwgpsClient {
  authorizeUrl(opts: { clientId: string; redirectUri: string; state: string }): string;
  exchangeCode(opts: { clientId: string; clientSecret: string; code: string; redirectUri: string }): Promise<RwgpsTokenSet>;
  revokeToken(opts: { clientId: string; clientSecret: string; accessToken: string }): Promise<void>;
  uploadTrip(accessToken: string, fit: Buffer, opts: { filename: string; name: string }): Promise<RwgpsTaskStatus>;
  taskStatus(accessToken: string, taskId: number): Promise<RwgpsTaskStatus>;
}

const TIMEOUT_MS = 25_000;

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 3_600_000);
  return undefined;
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 200) }; }
}

function mapHttpError(status: number, body: unknown, retryAfter: string | null): RwgpsError {
  const obj = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const errCode = typeof obj.error === 'string' ? obj.error : undefined;
  if (status === 401) return new RwgpsError('unauthorized', 'Ride with GPS token unauthorized.', errCode);
  if (status === 403) return new RwgpsError('forbidden', 'Ride with GPS access forbidden.', errCode);
  if (status === 429) return new RwgpsError('rate_limited', 'Ride with GPS rate limit reached.', errCode, parseRetryAfterMs(retryAfter));
  if (status === 400 || status === 422) return new RwgpsError('rejected', 'Ride with GPS rejected the request or FIT file.', errCode);
  return new RwgpsError('server', `Ride with GPS returned HTTP ${status}.`, errCode);
}

function parseTaskStatus(raw: unknown): RwgpsTaskStatus {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  const task = obj?.task && typeof obj.task === 'object' ? obj.task as Record<string, unknown> : obj;
  if (!task || typeof task.id !== 'number' || !Number.isInteger(task.id) || task.id <= 0) {
    throw new RwgpsError('changed', 'Unexpected Ride with GPS task response shape.');
  }
  const status = task.status === 'completed' ? 'completed' : 'pending';
  const items = Array.isArray(task.items) ? task.items as Array<Record<string, unknown>> : [];
  const errors = Array.isArray(task.errors) ? task.errors as Array<Record<string, unknown>> : [];
  const firstItem = items.find((i) => typeof i.item_id === 'number');
  const dup = errors.some((e) => e.code === 'duplicate');
  const firstErr = errors.find((e) => typeof e.code === 'string');
  return {
    id: task.id,
    status,
    tripId: firstItem && typeof firstItem.item_id === 'number' ? firstItem.item_id : null,
    duplicate: dup,
    errorCode: firstErr && typeof firstErr.code === 'string' ? firstErr.code : null,
  };
}

export function createRwgpsClient(fetchImpl: typeof fetch = fetch): RwgpsClient {
  async function request(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch {
      throw new RwgpsError('network', 'Network error talking to Ride with GPS.');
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
        state,
      });
      return `${RWGPS_AUTHORIZE_URL}?${q.toString()}`;
    },

    async exchangeCode({ clientId, clientSecret, code, redirectUri }) {
      const res = await request(RWGPS_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      const obj = json && typeof json === 'object' ? json as Record<string, unknown> : null;
      if (!obj || typeof obj.access_token !== 'string' || !obj.access_token) {
        throw new RwgpsError('changed', 'Unexpected Ride with GPS token response.');
      }
      return {
        accessToken: obj.access_token,
        scope: typeof obj.scope === 'string' ? obj.scope : 'user',
      };
    },

    async revokeToken({ clientId, clientSecret, accessToken }) {
      const res = await request(RWGPS_REVOKE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          token: accessToken,
        }),
      });
      if (res.ok || res.status === 400 || res.status === 401) return;
      const json = await readJson(res);
      throw mapHttpError(res.status, json, res.headers.get('retry-after'));
    },

    async uploadTrip(accessToken, fit, { filename, name }) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(fit)], { type: 'application/vnd.ant.fit' }), filename);
      form.append('name', name);
      const res = await request(`${RWGPS_API_BASE}/trips.json`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        body: form,
      });
      const json = await readJson(res);
      if (!res.ok) throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      return parseTaskStatus(json);
    },

    async taskStatus(accessToken, taskId) {
      const res = await request(`${RWGPS_API_BASE}/tasks/${encodeURIComponent(String(taskId))}.json`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
      const json = await readJson(res);
      if (!res.ok) throw mapHttpError(res.status, json, res.headers.get('retry-after'));
      return parseTaskStatus(json);
    },
  };
}
