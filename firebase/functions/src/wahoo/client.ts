/**
 * Wahoo Cloud API v1 client (https://cloud-api.wahooligan.com/).
 *
 * Read-only scopes: user_read workouts_read power_zones_read offline_data.
 * Never downloads FIT files (which contain GPS tracks; Wahoo API Agreement restricts location storage).
 * Never extracts PII from /v1/user (only numeric user id for webhook routing).
 */

export const WAHOO_BASE = 'https://api.wahooligan.com';
export const WAHOO_TOKEN_URL = `${WAHOO_BASE}/oauth/token`;

export type WahooErrorCode = 'auth' | 'rate_limit' | 'unavailable' | 'changed';

export class WahooError extends Error {
  constructor(
    public readonly code: WahooErrorCode,
    message: string,
    public readonly detail?: string,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'WahooError';
  }
}

export interface WahooTokenGrant {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface WahooUser {
  id: number;
}

export interface WahooWorkoutSummary {
  id: number;
  name?: string | null;
  ascent_accum?: string | number | null;
  cadence_avg?: string | number | null;
  calories_accum?: string | number | null;
  distance_accum?: string | number | null;
  duration_active_accum?: string | number | null;
  duration_paused_accum?: string | number | null;
  duration_total_accum?: string | number | null;
  heart_rate_avg?: string | number | null;
  power_bike_np_last?: string | number | null;
  power_bike_tss_last?: string | number | null;
  power_avg?: string | number | null;
  speed_avg?: string | number | null;
  work_accum?: string | number | null;
  time_zone?: string | null;
  manual?: boolean | null;
  edited?: boolean | null;
  fitness_app_id?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface WahooWorkout {
  id: number;
  starts?: string | null;
  minutes?: number | null;
  name?: string | null;
  workout_type_id?: number | null;
  day_code?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  workout_summary?: WahooWorkoutSummary | null;
}

export interface WahooWorkoutsPage {
  workouts: WahooWorkout[];
  total: number;
  page: number;
  per_page: number;
}

export interface WahooPowerZone {
  id: number;
  user_id?: number;
  zone_1?: number | string | null;
  zone_2?: number | string | null;
  zone_3?: number | string | null;
  zone_4?: number | string | null;
  zone_5?: number | string | null;
  zone_6?: number | string | null;
  zone_7?: number | string | null;
  ftp?: number | string | null;
  critical_power?: number | string | null;
  zone_count?: number | string | null;
  workout_type_id?: number | null;
  workout_type_family_id?: number | null;
  workout_type_location_id?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

const TIMEOUT_MS = 20_000;

export class WahooClient {
  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly baseUrl: string = WAHOO_BASE,
  ) {}

  async exchangeCode(args: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
  }): Promise<WahooTokenGrant> {
    const body = new URLSearchParams({
      client_id: args.clientId,
      client_secret: args.clientSecret,
      redirect_uri: args.redirectUri,
      code: args.code,
      grant_type: 'authorization_code',
    });
    return this.requestToken(body);
  }

  async refreshToken(args: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
  }): Promise<WahooTokenGrant> {
    const body = new URLSearchParams({
      client_id: args.clientId,
      client_secret: args.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: args.refreshToken,
    });
    return this.requestToken(body);
  }

  private async requestToken(body: URLSearchParams): Promise<WahooTokenGrant> {
    const res = await this.doFetch(`${this.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new WahooError('auth', `Wahoo token request rejected (${res.status})`, `token:${res.status}`);
    }
    if (res.status === 429) {
      throw new WahooError('rate_limit', 'Wahoo rate limit', 'token:429', retryAfter(res));
    }
    if (res.status >= 500) {
      throw new WahooError('unavailable', `Wahoo server error (${res.status})`, `token:${res.status}`);
    }
    if (!res.ok) {
      throw new WahooError('changed', `Unexpected Wahoo token status ${res.status}`, `token:${res.status}`);
    }
    const json = await parseJson(res, 'token');
    const accessToken = typeof json.access_token === 'string' ? json.access_token : '';
    const refreshToken = typeof json.refresh_token === 'string' ? json.refresh_token : '';
    const expiresIn = typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) ? json.expires_in : 7200;
    if (!accessToken || !refreshToken) {
      throw new WahooError('changed', 'Wahoo token response missing tokens', 'token:missing_fields');
    }
    return { accessToken, refreshToken, expiresAt: this.now() + expiresIn * 1000 };
  }

  /** Reads only the numeric Wahoo user id (for webhook routing). Never returns PII. */
  async getUser(accessToken: string): Promise<WahooUser> {
    const json = await this.getJson('/v1/user', accessToken);
    if (typeof json.id !== 'number' || !Number.isInteger(json.id)) {
      throw new WahooError('changed', 'Wahoo /v1/user missing numeric id', 'user:missing_id');
    }
    return { id: json.id };
  }

  async listWorkouts(accessToken: string, page = 1, perPage = 30): Promise<WahooWorkoutsPage> {
    const qs = new URLSearchParams({ page: String(page), per_page: String(perPage) });
    const json = await this.getJson(`/v1/workouts?${qs}`, accessToken);
    if (!Array.isArray(json.workouts)) {
      throw new WahooError('changed', 'Wahoo /v1/workouts missing workouts array', 'workouts:missing_array');
    }
    return {
      workouts: json.workouts as WahooWorkout[],
      total: typeof json.total === 'number' ? json.total : json.workouts.length,
      page: typeof json.page === 'number' ? json.page : page,
      per_page: typeof json.per_page === 'number' ? json.per_page : perPage,
    };
  }

  async listPowerZones(accessToken: string): Promise<WahooPowerZone[]> {
    const res = await this.doFetch(`${this.baseUrl}/v1/power_zones`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (res.status === 401) throw new WahooError('auth', 'Wahoo unauthorized', 'power_zones:401');
    if (res.status === 403 || res.status === 404) return [];
    if (res.status === 429) throw new WahooError('rate_limit', 'Wahoo rate limit', 'power_zones:429', retryAfter(res));
    if (res.status >= 500) throw new WahooError('unavailable', `Wahoo error ${res.status}`, `power_zones:${res.status}`);
    if (!res.ok) throw new WahooError('changed', `Unexpected Wahoo power_zones status ${res.status}`, `power_zones:${res.status}`);
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new WahooError('changed', 'Wahoo power_zones invalid JSON', 'power_zones:json');
    }
    if (!Array.isArray(data)) {
      throw new WahooError('changed', 'Wahoo power_zones expected array', 'power_zones:not_array');
    }
    return data as WahooPowerZone[];
  }

  /** Revokes all permissions for KROK on the user's Wahoo account. 401/403/404 treated as already revoked. */
  async revokePermissions(accessToken: string): Promise<void> {
    const res = await this.doFetch(`${this.baseUrl}/v1/permissions`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (res.ok || res.status === 401 || res.status === 403 || res.status === 404) return;
    if (res.status === 429) throw new WahooError('rate_limit', 'Wahoo rate limit', 'revoke:429', retryAfter(res));
    if (res.status >= 500) throw new WahooError('unavailable', `Wahoo error ${res.status}`, `revoke:${res.status}`);
    throw new WahooError('changed', `Unexpected Wahoo revoke status ${res.status}`, `revoke:${res.status}`);
  }

  private async getJson(path: string, accessToken: string): Promise<Record<string, unknown>> {
    const res = await this.doFetch(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (res.status === 401) throw new WahooError('auth', 'Wahoo unauthorized', `${path}:401`);
    if (res.status === 403) throw new WahooError('auth', 'Wahoo forbidden', `${path}:403`);
    if (res.status === 429) throw new WahooError('rate_limit', 'Wahoo rate limit', `${path}:429`, retryAfter(res));
    if (res.status >= 500) throw new WahooError('unavailable', `Wahoo server error ${res.status}`, `${path}:${res.status}`);
    if (!res.ok) throw new WahooError('changed', `Unexpected Wahoo status ${res.status}`, `${path}:${res.status}`);
    return parseJson(res, path);
  }

  private async doFetch(url: string, init: RequestInit): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      return await this.fetchFn(url, { ...init, signal: ctrl.signal });
    } catch (err) {
      throw new WahooError('unavailable', `Wahoo network error: ${(err as Error).message}`, 'network');
    } finally {
      clearTimeout(timer);
    }
  }
}

async function parseJson(res: Response, tag: string): Promise<Record<string, unknown>> {
  try {
    const data = await res.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new WahooError('changed', `Wahoo ${tag} response not an object`, `${tag}:shape`);
    }
    return data as Record<string, unknown>;
  } catch (err) {
    if (err instanceof WahooError) throw err;
    throw new WahooError('changed', `Wahoo ${tag} invalid JSON`, `${tag}:json`);
  }
}

function retryAfter(res: Response): number | undefined {
  const reset = res.headers.get('X-RateLimit-Reset') ?? res.headers.get('Retry-After');
  if (!reset) return undefined;
  const n = Number(reset);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 3600) : undefined;
}
