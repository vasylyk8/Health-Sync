/**
 * The Withings Health Data API calls KROK makes, read-only towards the user's body, activity, sleep and workouts:
 * - POST https://wbsapi.withings.net/v2/oauth2    (action=requesttoken for code exchange/refresh; action=revoke)
 * - POST https://wbsapi.withings.net/v2/signature (action=getnonce, HMAC-SHA256 signed with client_secret)
 * - POST https://wbsapi.withings.net/measure      (action=getmeas, category=1, explicit non-prohibited meastypes)
 * - POST https://wbsapi.withings.net/v2/measure   (action=getactivity, action=getworkouts)
 * - POST https://wbsapi.withings.net/v2/sleep     (action=getsummary)
 *
 * Official docs: https://developer.withings.com/api-reference/
 * Tokens and userids never appear in errors or logs; error details are an HTTP/Withings status or fixed words only.
 * Never requests blood pressure (9, 10), ECG (135-139, Heart v2), glucose (182), reproductive health, or medications.
 */
import { createHmac } from 'node:crypto';

export const WITHINGS_API_BASE = 'https://wbsapi.withings.net';
const USER_AGENT = 'KROK/1.0 (+https://krok-1d60a.web.app; support@2ndopinions.ai)';
const TIMEOUT_MS = 20_000;

/**
 * Explicit allowlist of Withings measure types KROK requests in Measure - Getmeas.
 * Strictly excludes blood pressure (9, 10), ECG/AFib (135-139), blood glucose (182), and any clinical/prohibited type.
 */
export const ALLOWED_MEASTYPES = [
  1,   // Weight (kg)
  4,   // Height (m)
  5,   // Fat Free Mass (kg)
  6,   // Fat Ratio (%)
  8,   // Fat Mass Weight (kg)
  11,  // Heart Pulse (bpm)
  12,  // Temperature (C)
  54,  // SpO2 (%)
  71,  // Body Temperature (C)
  73,  // Skin Temperature (C)
  76,  // Muscle Mass (kg)
  77,  // Hydration / Body Water (kg)
  88,  // Bone Mass (kg)
  91,  // Pulse Wave Velocity (m/s)
  123, // VO2 max (ml/min/kg)
  155, // Vascular Age (years)
  170, // Visceral Fat (index)
  226, // Basal Metabolic Rate (kcal)
  227, // Metabolic Age (years)
] as const;

export const ACTIVITY_DATA_FIELDS = [
  'steps', 'distance', 'elevation', 'soft', 'moderate', 'intense', 'active',
  'calories', 'totalcalories', 'hr_average', 'hr_min', 'hr_max',
].join(',');

export const SLEEP_DATA_FIELDS = [
  'asleepduration', 'deepsleepduration', 'lightsleepduration', 'remsleepduration',
  'wakeupduration', 'total_sleep_time', 'total_timeinbed', 'sleep_efficiency',
  'sleep_latency', 'durationtosleep', 'hr_average', 'hr_min', 'hr_max',
  'rr_average', 'rr_min', 'rr_max', 'sleep_score', 'snoring',
  'breathing_disturbances_intensity',
].join(',');

export const WORKOUT_DATA_FIELDS = [
  'calories', 'effduration', 'intensity', 'manual_distance', 'manual_calories',
  'hr_average', 'hr_min', 'hr_max', 'hr_zone_0', 'hr_zone_1', 'hr_zone_2', 'hr_zone_3',
  'pause_duration', 'algo_pause_duration', 'spo2_average', 'steps', 'distance',
  'elevation', 'pool_laps', 'strokes', 'pool_length',
].join(',');

export type WithingsErrorCode = 'unauthorized' | 'forbidden' | 'rate_limited' | 'unavailable' | 'changed' | 'bad_grant';

export class WithingsError extends Error {
  constructor(readonly code: WithingsErrorCode, message: string, readonly retryAfterMs?: number, readonly detail?: string) {
    super(message);
    this.name = 'WithingsError';
  }
}

export interface WithingsTokenGrant {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms when the access token expires. */
  expiresAt: number;
  /** Withings userid (needed for OAuth2 revoke; kept only inside KMS-encrypted tokens). */
  userid: string;
}

export interface WithingsMeasureItem {
  value: number;
  type: number;
  unit: number;
}

export interface WithingsMeasureGroup {
  grpid: number;
  date: number; // Unix seconds
  created?: number;
  modified?: number;
  category: number; // 1 = real measurement, 2 = objective
  deviceid?: string | null;
  timezone?: string | null;
  measures: WithingsMeasureItem[];
}

export interface WithingsActivity {
  date: string; // YYYY-MM-DD
  timezone?: string | null;
  deviceid?: string | null;
  steps?: number | null;
  distance?: number | null;
  elevation?: number | null;
  soft?: number | null;
  moderate?: number | null;
  intense?: number | null;
  active?: number | null;
  calories?: number | null;
  totalcalories?: number | null;
  hr_average?: number | null;
  hr_min?: number | null;
  hr_max?: number | null;
}

export interface WithingsSleepSummary {
  id?: number | string;
  timezone?: string | null;
  model?: number | null;
  startdate: number; // Unix seconds
  enddate: number;   // Unix seconds
  date: string;      // YYYY-MM-DD (morning sleep ends)
  modified?: number;
  data?: {
    asleepduration?: number | null;
    deepsleepduration?: number | null;
    lightsleepduration?: number | null;
    remsleepduration?: number | null;
    wakeupduration?: number | null;
    total_sleep_time?: number | null;
    total_timeinbed?: number | null;
    sleep_efficiency?: number | null;
    sleep_latency?: number | null;
    durationtosleep?: number | null;
    hr_average?: number | null;
    hr_min?: number | null;
    hr_max?: number | null;
    rr_average?: number | null;
    rr_min?: number | null;
    rr_max?: number | null;
    sleep_score?: number | null;
    snoring?: number | null;
    breathing_disturbances_intensity?: number | null;
  } | null;
}

export interface WithingsWorkout {
  id: number | string;
  category: number;
  timezone?: string | null;
  model?: number | null;
  startdate: number; // Unix seconds
  enddate: number;   // Unix seconds
  date?: string | null;
  modified?: number;
  deviceid?: string | null;
  data?: {
    calories?: number | null;
    effduration?: number | null;
    intensity?: number | null;
    manual_distance?: number | null;
    manual_calories?: number | null;
    hr_average?: number | null;
    hr_min?: number | null;
    hr_max?: number | null;
    hr_zone_0?: number | null;
    hr_zone_1?: number | null;
    hr_zone_2?: number | null;
    hr_zone_3?: number | null;
    pause_duration?: number | null;
    algo_pause_duration?: number | null;
    spo2_average?: number | null;
    steps?: number | null;
    distance?: number | null;
    elevation?: number | null;
    pool_laps?: number | null;
    strokes?: number | null;
    pool_length?: number | null;
  } | null;
}

export interface WithingsPage<T> {
  items: T[];
  more: boolean;
  offset: number;
}

/** Withings HMAC-SHA256 signature helper: signs comma-joined values in alphabetical key order. */
export function signWithings(clientSecret: string, valuesInKeyOrder: readonly string[]): string {
  return createHmac('sha256', clientSecret).update(valuesInKeyOrder.join(',')).digest('hex');
}

const AUTH_STATUSES = new Set([100, 101, 102, 200, 250, 401, 2555]);

export class WithingsClient {
  calls = 0;
  /** Items dropped because they lacked valid required fields (counted, never silently). */
  skipped = 0;

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly base = WITHINGS_API_BASE,
    private readonly now: () => number = Date.now,
  ) {}

  private async postForm(path: string, params: URLSearchParams, accessToken?: string): Promise<Record<string, unknown>> {
    this.calls++;
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    let res: Response;
    try {
      res = await this.fetchFn(this.base + path, {
        method: 'POST',
        headers,
        body: params,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new WithingsError('unavailable', 'Withings could not be reached.', undefined, 'network');
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      throw new WithingsError('rate_limited', 'Withings asked KROK to slow down.', Number.isFinite(after) && after > 0 ? after * 1000 : undefined, 'HTTP 429');
    }
    if (res.status === 401) throw new WithingsError('unauthorized', 'Withings no longer accepts KROK\'s access.', undefined, 'HTTP 401');
    if (res.status === 403) throw new WithingsError('forbidden', 'Withings refused this request.', undefined, 'HTTP 403');
    if (res.status >= 500) throw new WithingsError('unavailable', 'Withings is having trouble.', undefined, `HTTP ${res.status}`);

    const j = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (!j || typeof j.status !== 'number') {
      throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, `HTTP ${res.status} bad json`);
    }
    return j;
  }

  private checkApiStatus(j: Record<string, unknown>, context: string, forAuth = false): Record<string, unknown> {
    const status = j.status as number;
    if (status === 0) {
      if (!j.body || typeof j.body !== 'object') {
        throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, `${context}: missing body`);
      }
      return j.body as Record<string, unknown>;
    }
    if (status === 601) {
      throw new WithingsError('rate_limited', 'Withings asked KROK to slow down.', undefined, 'status 601');
    }
    if (AUTH_STATUSES.has(status)) {
      throw new WithingsError('unauthorized', 'Withings no longer accepts KROK\'s access.', undefined, `status ${status}`);
    }
    if (status === 403) {
      throw new WithingsError('forbidden', 'Withings refused this request.', undefined, `status ${status}`);
    }
    if (status >= 500 && status < 600 || status === 2554) {
      throw new WithingsError('unavailable', 'Withings is having trouble.', undefined, `status ${status}`);
    }
    if (forAuth) {
      throw new WithingsError('bad_grant', 'Withings did not accept the sign-in.', undefined, `status ${status}`);
    }
    throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, `${context}: status ${status}`);
  }

  private parseTokenBody(body: Record<string, unknown>): WithingsTokenGrant {
    const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : '';
    const expiresIn = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) && body.expires_in > 0 ? body.expires_in : 0;
    const useridRaw = body.userid;
    const userid = typeof useridRaw === 'string' ? useridRaw : typeof useridRaw === 'number' && Number.isInteger(useridRaw) ? String(useridRaw) : '';
    if (!accessToken || !refreshToken || !expiresIn || !userid) {
      throw new WithingsError('changed', 'Withings answered the sign-in in an unexpected way.', undefined, 'token response fields');
    }
    return { accessToken, refreshToken, expiresAt: this.now() + expiresIn * 1000, userid };
  }

  /** Exchanges an authorization code for access + refresh tokens and userid. */
  async exchangeCode(o: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<WithingsTokenGrant> {
    const params = new URLSearchParams({
      action: 'requesttoken',
      grant_type: 'authorization_code',
      client_id: o.clientId,
      client_secret: o.clientSecret,
      code: o.code,
      redirect_uri: o.redirectUri,
    });
    const j = await this.postForm('/v2/oauth2', params);
    return this.parseTokenBody(this.checkApiStatus(j, 'exchangeCode', true));
  }

  /** Exchanges a refresh token for a new access token and rotated refresh token. */
  async refreshToken(o: { clientId: string; clientSecret: string; refreshToken: string }): Promise<WithingsTokenGrant> {
    const params = new URLSearchParams({
      action: 'requesttoken',
      grant_type: 'refresh_token',
      client_id: o.clientId,
      client_secret: o.clientSecret,
      refresh_token: o.refreshToken,
    });
    const j = await this.postForm('/v2/oauth2', params);
    const status = j.status as number;
    // Withings returns status 503 or 601 transiently, and 401/250/400/503-invalid_grant when refresh token is revoked.
    if (status === 400 || AUTH_STATUSES.has(status) || (status !== 0 && typeof j.error === 'string' && /invalid_grant|invalid_token|expired/i.test(j.error))) {
      throw new WithingsError('unauthorized', 'Withings no longer accepts KROK\'s access.', undefined, `refresh status ${status}`);
    }
    return this.parseTokenBody(this.checkApiStatus(j, 'refreshToken'));
  }

  /** Requests a single-use nonce for signed Withings API calls (e.g. OAuth2 revoke). */
  async getNonce(o: { clientId: string; clientSecret: string }): Promise<string> {
    const timestamp = String(Math.floor(this.now() / 1000));
    const signature = signWithings(o.clientSecret, ['getnonce', o.clientId, timestamp]);
    const params = new URLSearchParams({
      action: 'getnonce',
      client_id: o.clientId,
      timestamp,
      signature,
    });
    const j = await this.postForm('/v2/signature', params);
    const body = this.checkApiStatus(j, 'getNonce');
    const nonce = typeof body.nonce === 'string' ? body.nonce : '';
    if (!nonce) throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, 'getNonce: missing nonce');
    return nonce;
  }

  /** Revokes KROK's OAuth2 access for a user at Withings (invalidates tokens and unsubscribes notifications). */
  async revokeUser(o: { clientId: string; clientSecret: string; userid: string }): Promise<void> {
    const nonce = await this.getNonce({ clientId: o.clientId, clientSecret: o.clientSecret });
    const signature = signWithings(o.clientSecret, ['revoke', o.clientId, nonce]);
    const params = new URLSearchParams({
      action: 'revoke',
      client_id: o.clientId,
      nonce,
      signature,
      userid: o.userid,
    });
    const j = await this.postForm('/v2/oauth2', params);
    const status = j.status as number;
    // Status 0 = revoked; 401/250/2555 = already revoked or unknown user, treat as done.
    if (status === 0 || AUTH_STATUSES.has(status)) return;
    this.checkApiStatus(j, 'revokeUser');
  }

  /** Fetches body composition, temperature, SpO2 and VO2max measures (strict allowlist, category=1 real measures). */
  async getMeasures(
    accessToken: string,
    opts: { startdate?: number; enddate?: number; lastupdate?: number; offset?: number } = {},
  ): Promise<WithingsPage<WithingsMeasureGroup>> {
    const params = new URLSearchParams({
      action: 'getmeas',
      category: '1',
      meastypes: ALLOWED_MEASTYPES.join(','),
    });
    if (opts.lastupdate !== undefined) {
      params.set('lastupdate', String(Math.floor(opts.lastupdate)));
    } else {
      if (opts.startdate !== undefined) params.set('startdate', String(Math.floor(opts.startdate)));
      if (opts.enddate !== undefined) params.set('enddate', String(Math.floor(opts.enddate)));
    }
    if (opts.offset && opts.offset > 0) params.set('offset', String(opts.offset));

    const j = await this.postForm('/measure', params, accessToken);
    const body = this.checkApiStatus(j, 'getMeasures');
    const raw = body.measuregrps;
    if (!Array.isArray(raw)) throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, 'getmeas: measuregrps not a list');
    const items: WithingsMeasureGroup[] = [];
    const fallbackTz = typeof body.timezone === 'string' ? body.timezone : null;
    for (const item of raw) {
      if (isValidMeasureGroup(item)) {
        items.push({ ...item, timezone: item.timezone ?? fallbackTz });
      } else {
        this.skipped++;
      }
    }
    return {
      items,
      more: body.more === 1 || body.more === true,
      offset: typeof body.offset === 'number' && body.offset > 0 ? body.offset : 0,
    };
  }

  /** Fetches daily activity summaries (steps, distance, calories, elevation, HR). */
  async getActivity(
    accessToken: string,
    opts: { startdateymd?: string; enddateymd?: string; lastupdate?: number; offset?: number } = {},
  ): Promise<WithingsPage<WithingsActivity>> {
    const params = new URLSearchParams({
      action: 'getactivity',
      data_fields: ACTIVITY_DATA_FIELDS,
    });
    if (opts.lastupdate !== undefined) {
      params.set('lastupdate', String(Math.floor(opts.lastupdate)));
    } else {
      if (opts.startdateymd) params.set('startdateymd', opts.startdateymd);
      if (opts.enddateymd) params.set('enddateymd', opts.enddateymd);
    }
    if (opts.offset && opts.offset > 0) params.set('offset', String(opts.offset));

    const j = await this.postForm('/v2/measure', params, accessToken);
    const body = this.checkApiStatus(j, 'getActivity');
    const raw = body.activities;
    if (!Array.isArray(raw)) throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, 'getactivity: activities not a list');
    const items: WithingsActivity[] = [];
    for (const item of raw) {
      if (isValidActivity(item)) items.push(item);
      else this.skipped++;
    }
    return {
      items,
      more: body.more === 1 || body.more === true,
      offset: typeof body.offset === 'number' && body.offset > 0 ? body.offset : 0,
    };
  }

  /** Fetches nightly sleep summaries (stages, durations, HR, respiratory rate, score, snoring). */
  async getSleepSummary(
    accessToken: string,
    opts: { startdateymd?: string; enddateymd?: string; lastupdate?: number; offset?: number } = {},
  ): Promise<WithingsPage<WithingsSleepSummary>> {
    const params = new URLSearchParams({
      action: 'getsummary',
      data_fields: SLEEP_DATA_FIELDS,
    });
    if (opts.lastupdate !== undefined) {
      params.set('lastupdate', String(Math.floor(opts.lastupdate)));
    } else {
      if (opts.startdateymd) params.set('startdateymd', opts.startdateymd);
      if (opts.enddateymd) params.set('enddateymd', opts.enddateymd);
    }
    if (opts.offset && opts.offset > 0) params.set('offset', String(opts.offset));

    const j = await this.postForm('/v2/sleep', params, accessToken);
    const body = this.checkApiStatus(j, 'getSleepSummary');
    const raw = body.series;
    if (!Array.isArray(raw)) throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, 'getsummary: series not a list');
    const items: WithingsSleepSummary[] = [];
    for (const item of raw) {
      if (isValidSleepSummary(item)) items.push(item);
      else this.skipped++;
    }
    return {
      items,
      more: body.more === 1 || body.more === true,
      offset: typeof body.offset === 'number' && body.offset > 0 ? body.offset : 0,
    };
  }

  /** Fetches workouts recorded on Withings devices. */
  async getWorkouts(
    accessToken: string,
    opts: { startdateymd?: string; enddateymd?: string; lastupdate?: number; offset?: number } = {},
  ): Promise<WithingsPage<WithingsWorkout>> {
    const params = new URLSearchParams({
      action: 'getworkouts',
      data_fields: WORKOUT_DATA_FIELDS,
    });
    if (opts.lastupdate !== undefined) {
      params.set('lastupdate', String(Math.floor(opts.lastupdate)));
    } else {
      if (opts.startdateymd) params.set('startdateymd', opts.startdateymd);
      if (opts.enddateymd) params.set('enddateymd', opts.enddateymd);
    }
    if (opts.offset && opts.offset > 0) params.set('offset', String(opts.offset));

    const j = await this.postForm('/v2/measure', params, accessToken);
    const body = this.checkApiStatus(j, 'getWorkouts');
    const raw = body.series;
    if (!Array.isArray(raw)) throw new WithingsError('changed', 'Withings answered in an unexpected way.', undefined, 'getworkouts: series not a list');
    const items: WithingsWorkout[] = [];
    for (const item of raw) {
      if (isValidWorkout(item)) items.push(item);
      else this.skipped++;
    }
    return {
      items,
      more: body.more === 1 || body.more === true,
      offset: typeof body.offset === 'number' && body.offset > 0 ? body.offset : 0,
    };
  }
}

function isValidMeasureGroup(x: unknown): x is WithingsMeasureGroup {
  if (!x || typeof x !== 'object') return false;
  const g = x as Record<string, unknown>;
  return typeof g.grpid === 'number'
    && typeof g.date === 'number' && Number.isFinite(g.date) && g.date > 0
    && typeof g.category === 'number'
    && Array.isArray(g.measures);
}

function isValidActivity(x: unknown): x is WithingsActivity {
  if (!x || typeof x !== 'object') return false;
  const a = x as Record<string, unknown>;
  return typeof a.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.date);
}

function isValidSleepSummary(x: unknown): x is WithingsSleepSummary {
  if (!x || typeof x !== 'object') return false;
  const s = x as Record<string, unknown>;
  return typeof s.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.date)
    && typeof s.startdate === 'number' && Number.isFinite(s.startdate) && s.startdate > 0
    && typeof s.enddate === 'number' && Number.isFinite(s.enddate) && s.enddate >= s.startdate;
}

function isValidWorkout(x: unknown): x is WithingsWorkout {
  if (!x || typeof x !== 'object') return false;
  const w = x as Record<string, unknown>;
  const idOk = (typeof w.id === 'number' && Number.isInteger(w.id) && w.id > 0)
    || (typeof w.id === 'string' && /^[0-9A-Za-z._-]{1,64}$/.test(w.id));
  return idOk
    && typeof w.category === 'number' && Number.isInteger(w.category)
    && typeof w.startdate === 'number' && Number.isFinite(w.startdate) && w.startdate > 0
    && typeof w.enddate === 'number' && Number.isFinite(w.enddate) && w.enddate >= w.startdate;
}
