/**
 * Polar AccessLink API client (both Dynamic API v4 for full history and AccessLink v3 for live sync,
 * Cardio Load and SleepWise; docs/integrations/plans/polar.md).
 *
 * Read-only towards the user's data (except v3 user registration/deregistration required by Polar).
 * Tokens and health values never appear in errors or logs; error details are an HTTP status or fixed words only.
 */

export const POLAR_V4_AUTH_BASE = 'https://auth.polar.com';
export const POLAR_V3_AUTH_BASE = 'https://flow.polar.com';
export const POLAR_V3_TOKEN_BASE = 'https://polarremote.com';
export const POLAR_API_BASE = 'https://www.polaraccesslink.com';

const USER_AGENT = 'KROK/1.0 (+https://krok-1d60a.web.app; support@2ndopinions.ai)';
const TIMEOUT_MS = 20_000;

export type PolarErrorCode = 'unauthorized' | 'forbidden' | 'rate_limited' | 'unavailable' | 'changed' | 'bad_grant';

export class PolarError extends Error {
  constructor(
    readonly code: PolarErrorCode,
    message: string,
    readonly retryAfterMs?: number,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'PolarError';
  }
}

export interface PolarV4TokenGrant {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scope: string[];
}

export interface PolarV3TokenGrant {
  accessToken: string;
  expiresIn: number;
  xUserId: string;
}

export interface PolarSport {
  id: string;
  name: string;
}

export interface PolarClientBases {
  v4Auth?: string;
  v3Token?: string;
  api?: string;
}

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

export class PolarClient {
  calls = 0;
  skipped = 0;
  private readonly v4AuthBase: string;
  private readonly v3TokenBase: string;
  private readonly apiBase: string;

  constructor(private readonly fetchFn: typeof fetch = fetch, bases: PolarClientBases = {}) {
    this.v4AuthBase = bases.v4Auth ?? POLAR_V4_AUTH_BASE;
    this.v3TokenBase = bases.v3Token ?? POLAR_V3_TOKEN_BASE;
    this.apiBase = bases.api ?? POLAR_API_BASE;
  }

  private async request(url: string, init: RequestInit & { auth?: string }): Promise<Response> {
    this.calls++;
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    };
    if (init.auth) headers.Authorization = init.auth;
    let res: Response;
    try {
      res = await this.fetchFn(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new PolarError('unavailable', 'Polar could not be reached.', undefined, 'network');
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      const resetHeader = res.headers.get('ratelimit-reset')?.split(',')[0]?.trim();
      const resetSec = resetHeader ? Number(resetHeader) : NaN;
      const sec = Number.isFinite(after) && after > 0 ? after : Number.isFinite(resetSec) && resetSec > 0 ? resetSec : undefined;
      throw new PolarError('rate_limited', 'Polar asked KROK to slow down.', sec ? sec * 1000 : undefined, 'HTTP 429');
    }
    if (res.status === 401) throw new PolarError('unauthorized', 'Polar no longer accepts KROK\'s access.', undefined, 'HTTP 401');
    if (res.status === 403) throw new PolarError('forbidden', 'Polar refused this request (consent may be missing or revoked).', undefined, 'HTTP 403');
    if (res.status >= 500) throw new PolarError('unavailable', 'Polar is having trouble.', undefined, `HTTP ${res.status}`);
    return res;
  }

  // ---------------------------------------------------------------------------
  // Polar AccessLink Dynamic API v4 (OAuth + Data)

  async exchangeV4Code(o: { clientId: string; clientSecret: string; code: string; redirectUri: string }): Promise<PolarV4TokenGrant> {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri });
    const res = await this.request(`${this.v4AuthBase}/oauth/token`, {
      method: 'POST',
      auth: basicAuth(o.clientId, o.clientSecret),
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (res.status >= 400) throw new PolarError('bad_grant', 'Polar did not accept the sign-in.', undefined, `HTTP ${res.status}`);
    return this.parseV4Token(res);
  }

  async refreshV4Token(o: { clientId: string; clientSecret: string; refreshToken: string }): Promise<PolarV4TokenGrant> {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: o.refreshToken });
    const res = await this.request(`${this.v4AuthBase}/oauth/token`, {
      method: 'POST',
      auth: basicAuth(o.clientId, o.clientSecret),
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (res.status === 400) throw new PolarError('unauthorized', 'Polar refresh token is no longer valid.', undefined, 'HTTP 400');
    if (res.status >= 400) throw new PolarError('changed', 'Polar did not refresh the token.', undefined, `HTTP ${res.status}`);
    return this.parseV4Token(res);
  }

  private async parseV4Token(res: Response): Promise<PolarV4TokenGrant> {
    const j = await res.json().catch(() => null) as Record<string, unknown> | null;
    const accessToken = typeof j?.access_token === 'string' ? j.access_token : '';
    const refreshToken = typeof j?.refresh_token === 'string' ? j.refresh_token : '';
    const expiresIn = typeof j?.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : 43_200;
    if (!accessToken || !refreshToken) throw new PolarError('changed', 'Polar answered the sign-in in an unexpected way.', undefined, 'v4 token fields');
    const scope = typeof j?.scope === 'string' ? j.scope.split(/[,\s]+/).filter(Boolean) : [];
    return { accessToken, refreshToken, expiresIn, scope };
  }

  /** Best-effort RFC 7009 revocation for v4; Polar v4 docs do not mandate a revoke endpoint, so 404/405 counts as done. */
  async revokeV4Token(o: { clientId: string; clientSecret: string; token: string }): Promise<void> {
    try {
      const body = new URLSearchParams({ token: o.token });
      const res = await this.request(`${this.v4AuthBase}/oauth/revoke`, {
        method: 'POST',
        auth: basicAuth(o.clientId, o.clientSecret),
        body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      if (res.status >= 400 && res.status !== 404 && res.status !== 405 && res.status !== 400) {
        throw new PolarError('unavailable', 'Polar did not confirm token revocation.', undefined, `HTTP ${res.status}`);
      }
    } catch (err) {
      if (err instanceof PolarError && (err.code === 'unauthorized' || err.code === 'forbidden')) return;
      throw err;
    }
  }

  private async getJson(path: string, token: string): Promise<Record<string, unknown> | unknown[] | null> {
    const res = await this.request(`${this.apiBase}${path}`, { method: 'GET', auth: `Bearer ${token}` });
    if (res.status === 204 || res.status === 404) return null;
    if (res.status >= 400) throw new PolarError('changed', 'Polar answered in an unexpected way.', undefined, `HTTP ${res.status}`);
    const j = await res.json().catch(() => undefined);
    if (j === undefined || j === null) return null;
    if (typeof j !== 'object') throw new PolarError('changed', 'Polar answered in an unexpected way.', undefined, 'not an object');
    return j as Record<string, unknown> | unknown[];
  }

  async listSports(token: string): Promise<Map<string, string>> {
    const j = await this.getJson('/v4/data/sports/list', token);
    const list = (j as { sports?: unknown } | null)?.sports;
    const out = new Map<string, string>();
    if (!Array.isArray(list)) return out;
    for (const s of list) {
      if (!s || typeof s !== 'object') continue;
      const o = s as Record<string, unknown>;
      const id = typeof (o.id as { id?: unknown } | undefined)?.id === 'string'
        ? (o.id as { id: string }).id
        : typeof o.id === 'string' || typeof o.id === 'number' ? String(o.id) : '';
      const name = typeof o.name === 'string' ? o.name : '';
      if (id && name) out.set(id, name);
    }
    return out;
  }

  async listTrainingSessions(token: string, from: string, to: string, features?: string[]): Promise<Record<string, unknown>[]> {
    const qs = new URLSearchParams({ from, to });
    if (features?.length) qs.set('features', features.join(','));
    const j = await this.getJson(`/v4/data/training-sessions/list?${qs}`, token);
    if (!j) return [];
    const list = (j as { trainingSessions?: unknown }).trainingSessions;
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new PolarError('changed', 'Polar training sessions response changed.', undefined, 'trainingSessions not array');
    return list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  async listSleeps(token: string, from: string, to: string, features?: string[]): Promise<Record<string, unknown>[]> {
    const qs = new URLSearchParams({ from, to });
    if (features?.length) qs.set('features', features.join(','));
    const j = await this.getJson(`/v4/data/sleeps?${qs}`, token);
    if (!j) return [];
    const list = (j as { nightSleeps?: unknown }).nightSleeps;
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new PolarError('changed', 'Polar sleep response changed.', undefined, 'nightSleeps not array');
    return list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  async listNightlyRecharge(token: string, from: string, to: string): Promise<Record<string, unknown>[]> {
    const qs = new URLSearchParams({ from, to });
    const j = await this.getJson(`/v4/data/nightly-recharge-results?${qs}`, token);
    if (!j) return [];
    const outer = (j as { nightlyRechargeResults?: unknown }).nightlyRechargeResults;
    const list = Array.isArray(outer) ? outer : (outer as { nightlyRechargeResults?: unknown } | undefined)?.nightlyRechargeResults;
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new PolarError('changed', 'Polar Nightly Recharge response changed.', undefined, 'nightlyRechargeResults not array');
    return list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  async listActivities(token: string, from: string, to: string, features?: string[]): Promise<Record<string, unknown>[]> {
    const qs = new URLSearchParams({ from, to });
    if (features?.length) qs.set('features', features.join(','));
    const j = await this.getJson(`/v4/data/activity/list?${qs}`, token);
    if (!j) return [];
    const outer = (j as { activities?: unknown }).activities;
    const list = Array.isArray(outer) ? outer : (outer as { activityDays?: unknown } | undefined)?.activityDays;
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new PolarError('changed', 'Polar activity response changed.', undefined, 'activityDays not array');
    return list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  async listCalendar(token: string, from: string, to: string, features: string[] = ['weight', 'physical-information']): Promise<Record<string, unknown>[]> {
    const qs = new URLSearchParams({ from, to });
    if (features.length) qs.set('features', features.join(','));
    const j = await this.getJson(`/v4/data/calendar/list?${qs}`, token);
    if (!j) return [];
    const outer = (j as { data?: unknown }).data;
    const list = Array.isArray(outer) ? outer : (outer as { entries?: unknown } | undefined)?.entries;
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new PolarError('changed', 'Polar calendar response changed.', undefined, 'calendar entries not array');
    return list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  async listTemperature(token: string, from: string, to: string): Promise<Record<string, unknown>[]> {
    const qs = new URLSearchParams({ from, to });
    const j = await this.getJson(`/v4/data/temperature-measurements?${qs}`, token);
    if (!j) return [];
    const list = (j as { temperatureMeasurementPeriod?: unknown }).temperatureMeasurementPeriod;
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new PolarError('changed', 'Polar temperature response changed.', undefined, 'temperatureMeasurementPeriod not array');
    return list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  // ---------------------------------------------------------------------------
  // Polar AccessLink API v3 (OAuth + User Registration + Live Data)

  async exchangeV3Code(o: { clientId: string; clientSecret: string; code: string; redirectUri: string }): Promise<PolarV3TokenGrant> {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri });
    const res = await this.request(`${this.v3TokenBase}/v2/oauth2/token`, {
      method: 'POST',
      auth: basicAuth(o.clientId, o.clientSecret),
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (res.status >= 400) throw new PolarError('bad_grant', 'Polar did not accept the Live sync sign-in.', undefined, `HTTP ${res.status}`);
    const j = await res.json().catch(() => null) as Record<string, unknown> | null;
    const accessToken = typeof j?.access_token === 'string' ? j.access_token : '';
    const rawUser = j?.x_user_id;
    const xUserId = typeof rawUser === 'number' || typeof rawUser === 'string' ? String(rawUser) : '';
    const expiresIn = typeof j?.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : 31_535_999;
    if (!accessToken || !/^[0-9A-Za-z_-]{1,40}$/.test(xUserId)) {
      throw new PolarError('changed', 'Polar answered the Live sync sign-in in an unexpected way.', undefined, 'v3 token fields');
    }
    return { accessToken, expiresIn, xUserId };
  }

  /** Polar AccessLink v3 requires registering the user before reading any data. 409 Conflict = already registered (ok). */
  async registerV3User(token: string, memberId: string): Promise<void> {
    const res = await this.request(`${this.apiBase}/v3/users`, {
      method: 'POST',
      auth: `Bearer ${token}`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'member-id': memberId }),
    });
    if (res.status === 409 || (res.status >= 200 && res.status < 300)) return;
    throw new PolarError('changed', 'Polar did not register the user for Live sync.', undefined, `HTTP ${res.status}`);
  }

  /** De-registers the user from Polar AccessLink v3 (revokes v3 access). 401/403/404 = already gone. */
  async deregisterV3User(token: string, xUserId: string): Promise<void> {
    try {
      const res = await this.request(`${this.apiBase}/v3/users/${encodeURIComponent(xUserId)}`, {
        method: 'DELETE',
        auth: `Bearer ${token}`,
      });
      if (res.status >= 400 && res.status !== 404) {
        throw new PolarError('unavailable', 'Polar did not confirm Live sync disconnect.', undefined, `HTTP ${res.status}`);
      }
    } catch (err) {
      if (err instanceof PolarError && (err.code === 'unauthorized' || err.code === 'forbidden')) return;
      throw err;
    }
  }

  async listV3Exercises(token: string): Promise<Record<string, unknown>[]> {
    const j = await this.getJson('/v3/exercises?samples=false&zones=false&route=false', token);
    if (!j) return [];
    if (!Array.isArray(j)) throw new PolarError('changed', 'Polar v3 exercises response changed.', undefined, 'v3 exercises not array');
    return j.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  async listV3CardioLoad(token: string): Promise<Record<string, unknown>[]> {
    const j = await this.getJson('/v3/users/cardio-load/', token);
    if (!j) return [];
    if (Array.isArray(j)) return j.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
    return [];
  }

  async listV3SleepWiseAlertness(token: string): Promise<Record<string, unknown>[]> {
    const j = await this.getJson('/v3/users/sleepwise/alertness', token);
    if (!j) return [];
    if (Array.isArray(j)) return j.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
    return [];
  }

  async listV3SleepWiseBedtime(token: string): Promise<Record<string, unknown>[]> {
    const j = await this.getJson('/v3/users/sleepwise/circadian-bedtime', token);
    if (!j) return [];
    if (Array.isArray(j)) return j.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
    return [];
  }

  async listV3Sleeps(token: string): Promise<Record<string, unknown>[]> {
    const j = await this.getJson('/v3/users/sleep', token);
    if (!j) return [];
    const list = (j as { nights?: unknown }).nights;
    return Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
  }

  async listV3NightlyRecharge(token: string): Promise<Record<string, unknown>[]> {
    const j = await this.getJson('/v3/users/nightly-recharge', token);
    if (!j) return [];
    const list = (j as { recharges?: unknown }).recharges;
    return Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
  }

  async listV3Activities(token: string): Promise<Record<string, unknown>[]> {
    const j = await this.getJson('/v3/users/activities', token);
    if (!j) return [];
    const list = Array.isArray(j) ? j : (j as { activities?: unknown }).activities;
    return Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
  }
}
