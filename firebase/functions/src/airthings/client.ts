/**
 * Airthings Consumer API client (read-only), docs/integrations/plans/airthings.md.
 * Official docs: https://consumer-api-doc.airthings.com (OpenAPI https://consumer-api.airthings.com/openapi.yaml,
 * checked 16 Dec 2026).
 *
 * - Auth: the user creates one API client (Client Credentials) in their Airthings dashboard and gives KROK its id and
 *   secret. Token: POST https://accounts-api.airthings.com/v1/token
 *   { grant_type: client_credentials, client_id, client_secret, scope: ["read:device:current_values"] }.
 * - Data: GET /v1/accounts, GET /v1/accounts/{accountId}/devices,
 *   GET /v1/accounts/{accountId}/devices/{sn}/samples?start=&end=&resolution=HOUR&pageSize=&cursor=&unit=metric
 *   (columns oldest first; paging with `cursor` and the response's fixed start/end).
 * - One hourly request limit per API client; 429 carries X-RateLimit-Retry-After (seconds).
 *
 * Never logs credentials, tokens, headers or response bodies; error details are an HTTP status or fixed words only.
 */

export const AT_API_BASE = 'https://consumer-api.airthings.com';
export const AT_TOKEN_URL = 'https://accounts-api.airthings.com/v1/token';
export const AT_SCOPE = 'read:device:current_values';
const TIMEOUT_MS = 20_000;

/**
 * auth: the client id/secret no longer work (deleted or regenerated at Airthings): the user must connect again.
 * rate_limited: the client's hourly limit. server/network: try later. changed: an answer KROK can't read.
 */
export type AirthingsErrorCode = 'auth' | 'rate_limited' | 'server' | 'network' | 'changed';

export class AirthingsError extends Error {
  constructor(readonly code: AirthingsErrorCode, message: string, readonly detail?: string, readonly retryAfterSec?: number) {
    super(message);
    this.name = 'AirthingsError';
  }
}

export interface AirthingsDevice {
  serialNumber: string;
  name: string;
  productName: string | null;
  sensors: string[];
}

/** One page of samples: `time` (UTC ISO) and one column per sensor, same positions; `units` per column. */
export interface AirthingsSamples {
  time: string[];
  columns: Record<string, (number | null)[]>;
  units: Record<string, string>;
  start: string;
  end: string;
  cursor: string | null;
}

function retryAfter(res: Response): number | undefined {
  const raw = res.headers.get('x-ratelimit-retry-after') ?? res.headers.get('retry-after');
  const secs = Number(raw);
  return raw !== null && Number.isFinite(secs) && secs >= 0 ? Math.min(Math.ceil(secs), 3600) : undefined;
}

const SN_RE = /^[0-9A-Za-z_-]{1,40}$/;
const ACCOUNT_RE = /^[0-9A-Za-z_-]{1,80}$/;

export class AirthingsClient {
  calls = 0;

  constructor(private readonly fetchImpl: typeof fetch = fetch, private readonly apiBase = AT_API_BASE, private readonly tokenUrl = AT_TOKEN_URL) {}

  /** A short-lived access token for the user's own API client. Bad id/secret -> 'auth'. */
  async token(clientId: string, clientSecret: string): Promise<{ accessToken: string; expiresIn: number }> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope: [AT_SCOPE] }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AirthingsError('network', 'Airthings did not answer.', 'token: network');
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) throw new AirthingsError('auth', 'Airthings did not accept the client id and secret.', `token: ${res.status}`);
    if (res.status === 429) throw new AirthingsError('rate_limited', 'Airthings rate limit.', 'token: 429', retryAfter(res));
    if (!res.ok) throw new AirthingsError('server', 'Airthings is not available right now.', `token: ${res.status}`);
    const j = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!j || typeof j.access_token !== 'string' || !j.access_token) throw new AirthingsError('changed', 'Unexpected token answer.', 'token: shape');
    const expiresIn = typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : 3600;
    return { accessToken: j.access_token, expiresIn };
  }

  private async get(token: string, path: string, query?: Record<string, string>): Promise<unknown> {
    const url = new URL(this.apiBase + path);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    this.calls++;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new AirthingsError('network', 'Airthings did not answer.', `${path.split('/')[2] ?? 'api'}: network`);
    }
    const where = path.endsWith('/samples') ? 'samples' : path.endsWith('/devices') ? 'devices' : 'accounts';
    if (res.status === 401) throw new AirthingsError('auth', 'Airthings token was refused.', `${where}: 401`);
    if (res.status === 403 && where === 'samples') throw new AirthingsError('changed', 'Device is not in the account.', 'samples: 403');
    if (res.status === 403) throw new AirthingsError('auth', 'Airthings refused access.', `${where}: 403`);
    if (res.status === 429) throw new AirthingsError('rate_limited', 'Airthings rate limit.', `${where}: 429`, retryAfter(res));
    if (res.status === 400) throw new AirthingsError('changed', 'Airthings did not accept the request.', `${where}: 400`);
    if (!res.ok) throw new AirthingsError('server', 'Airthings is not available right now.', `${where}: ${res.status}`);
    const j = await res.json().catch(() => undefined);
    if (j === undefined) throw new AirthingsError('changed', 'Unexpected answer from Airthings.', `${where}: json`);
    return j;
  }

  async accounts(token: string): Promise<string[]> {
    const j = (await this.get(token, '/v1/accounts')) as { accounts?: { id?: unknown }[] } | null;
    if (!j || !Array.isArray(j.accounts)) throw new AirthingsError('changed', 'Unexpected accounts answer.', 'accounts: shape');
    return j.accounts.map((a) => a?.id).filter((id): id is string => typeof id === 'string' && ACCOUNT_RE.test(id));
  }

  async devices(token: string, accountId: string): Promise<AirthingsDevice[]> {
    const j = (await this.get(token, `/v1/accounts/${encodeURIComponent(accountId)}/devices`)) as { devices?: Record<string, unknown>[] } | null;
    if (!j || !Array.isArray(j.devices)) throw new AirthingsError('changed', 'Unexpected devices answer.', 'devices: shape');
    const out: AirthingsDevice[] = [];
    for (const d of j.devices) {
      const sn = d?.serialNumber;
      if (typeof sn !== 'string' || !SN_RE.test(sn)) continue;
      out.push({
        serialNumber: sn,
        name: typeof d.name === 'string' ? d.name.trim().slice(0, 60) : '',
        productName: typeof d.productName === 'string' ? d.productName.slice(0, 60) : null,
        sensors: Array.isArray(d.sensors) ? d.sensors.filter((s): s is string => typeof s === 'string') : [],
      });
    }
    return out;
  }

  /** One page of hourly averages over [start, end] (ISO, UTC), metric units. */
  async samples(token: string, accountId: string, sn: string, start: string, end: string, cursor?: string): Promise<AirthingsSamples> {
    const q: Record<string, string> = { start, end, resolution: 'HOUR', pageSize: '5000', unit: 'metric' };
    if (cursor) q.cursor = cursor;
    const j = (await this.get(token, `/v1/accounts/${encodeURIComponent(accountId)}/devices/${encodeURIComponent(sn)}/samples`, q)) as Record<string, unknown> | null;
    const data = j?.data as Record<string, unknown> | undefined;
    if (!j || !data || !Array.isArray(data.time)) throw new AirthingsError('changed', 'Unexpected samples answer.', 'samples: shape');
    const time = data.time.map((t) => (typeof t === 'string' ? t : ''));
    const columns: Record<string, (number | null)[]> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'time' || !Array.isArray(v)) continue; // a null column: the device has no such sensor
      if (v.length !== time.length) throw new AirthingsError('changed', 'Sample columns do not line up.', 'samples: columns');
      columns[k] = v.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null));
    }
    const units: Record<string, string> = {};
    if (j.units && typeof j.units === 'object') for (const [k, v] of Object.entries(j.units as Record<string, unknown>)) if (typeof v === 'string') units[k] = v.toLowerCase();
    return {
      time,
      columns,
      units,
      start: typeof j.start === 'string' ? j.start : start,
      end: typeof j.end === 'string' ? j.end : end,
      cursor: typeof j.cursor === 'string' && j.cursor ? j.cursor : null,
    };
  }
}
