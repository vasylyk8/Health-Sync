/**
 * The few Intervals.icu API calls KROK makes (docs/INTERVALS.md):
 * - POST https://intervals.icu/api/oauth/token   (code + PKCE verifier + client secret -> access token, athlete id)
 * - GET  /api/v1/athlete/{id}/events?oldest&newest&category&resolve=true   (planned workouts and races)
 * - POST /api/v1/athlete/0/activities   (one workout as a FIT file; ACTIVITY:WRITE)
 * - GET  /api/v1/athlete/0/activities?oldest&newest&fields   (only around a workout being sent: is it already there?)
 * - DELETE /api/v1/disconnect-app   (revoke KROK's token)
 * Tokens never appear in errors or logs; error details are an HTTP status or fixed words only.
 */
import { DATE_LOCAL, type IntervalsEvent } from './plan.js';

export const INTERVALS_BASE = 'https://intervals.icu';
export const CATEGORIES = ['WORKOUT', 'RACE_A', 'RACE_B', 'RACE_C'] as const;
const USER_AGENT = 'KROK/1.0 (+https://krok-1d60a.web.app; support@2ndopinions.ai)';
const TIMEOUT_MS = 20_000;

export type IntervalsErrorCode = 'unauthorized' | 'forbidden' | 'rate_limited' | 'unavailable' | 'changed' | 'bad_grant' | 'rejected';

export class IntervalsError extends Error {
  constructor(readonly code: IntervalsErrorCode, message: string, readonly retryAfterMs?: number, readonly detail?: string) {
    super(message);
    this.name = 'IntervalsError';
  }
}

export interface TokenGrant { accessToken: string; scope: string[]; athleteId: string }

/** Fields that change without anyone editing the plan (fitness figures, Intervals.icu's own pairing and bookkeeping). */
const VOLATILE = new Set(['icu_atl', 'icu_ctl', 'updated', 'paired_activity_id', 'push_errors', 'strain_score', 'attachments']);

export function withoutVolatile(ev: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(ev).filter(([k]) => !VOLATILE.has(k)));
}

/** An activity already on Intervals.icu near a workout KROK is about to send (only what the duplicate check needs). */
export interface ExistingActivity {
  /** Start, epoch ms (from start_date; null when only the local time is given). */
  startMs: number | null;
  /** Local start "YYYY-MM-DDTHH:MM:SS" as Intervals.icu gives it. */
  startLocal: string | null;
  /** Seconds; null for placeholders (activities from Strava come as stubs). */
  elapsedS: number | null;
  externalId: string | null;
}

/** Fields asked for in the duplicate check: nothing else is fetched. */
export const AROUND_FIELDS = ['id', 'start_date', 'start_date_local', 'elapsed_time', 'moving_time', 'external_id'] as const;

export interface UploadResult { created: boolean; activityId: string | null }

export class IntervalsClient {
  calls = 0;
  /** Lowest share of the app's daily request allowance left, as Intervals.icu reported it (X-RateLimit-*); null when not seen. */
  dailyLeft: number | null = null;
  /** Events dropped because they had no id, date or known category (counted, never silently). */
  skipped = 0;

  constructor(private readonly fetchFn: typeof fetch = fetch, private readonly base = INTERVALS_BASE) {}

  private async request(path: string, init: RequestInit & { auth?: string }): Promise<Response> {
    this.calls++;
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(init.headers as Record<string, string> | undefined) };
    if (init.auth) headers.Authorization = init.auth;
    let res: Response;
    try {
      res = await this.fetchFn(this.base + path, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new IntervalsError('unavailable', 'Intervals.icu could not be reached.', undefined, 'network');
    }
    this.noteRate(res.headers);
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      throw new IntervalsError('rate_limited', 'Intervals.icu asked KROK to slow down.', Number.isFinite(after) && after > 0 ? after * 1000 : undefined, 'HTTP 429');
    }
    if (res.status === 401) throw new IntervalsError('unauthorized', 'Intervals.icu no longer accepts KROK\'s access.', undefined, 'HTTP 401');
    // A 403 can mean revoked consent, a missing scope or a policy block: the caller treats it as "sign in again".
    if (res.status === 403) throw new IntervalsError('forbidden', 'Intervals.icu refused this request.', undefined, 'HTTP 403');
    if (res.status >= 500) throw new IntervalsError('unavailable', 'Intervals.icu is having trouble.', undefined, `HTTP ${res.status}`);
    return res;
  }

  private noteRate(h: Headers) {
    // "X-RateLimit-Limit: <15m>,<daily>" and "X-RateLimit-Remaining: <15m>,<daily>".
    const limit = Number((h.get('x-ratelimit-limit') ?? '').split(',')[1]);
    const left = Number((h.get('x-ratelimit-remaining') ?? '').split(',')[1]);
    if (limit > 0 && Number.isFinite(left)) this.dailyLeft = Math.min(this.dailyLeft ?? 1, Math.max(0, left) / limit);
  }

  /** Exchanges an authorization code (valid for 2 minutes) for the athlete's access token. */
  async exchangeCode(o: { clientId: string; clientSecret: string; code: string; verifier: string }): Promise<TokenGrant> {
    const body = new URLSearchParams({ client_id: o.clientId, client_secret: o.clientSecret, code: o.code, code_verifier: o.verifier });
    const res = await this.request('/api/oauth/token', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (res.status >= 400) throw new IntervalsError('bad_grant', 'Intervals.icu did not accept the sign-in.', undefined, `HTTP ${res.status}`);
    const j = await res.json().catch(() => null) as { access_token?: unknown; scope?: unknown; athlete?: { id?: unknown } } | null;
    const token = typeof j?.access_token === 'string' ? j.access_token : '';
    const athlete = j?.athlete?.id;
    const athleteId = typeof athlete === 'string' || typeof athlete === 'number' ? String(athlete) : '';
    if (!token || !/^[A-Za-z0-9-]{1,40}$/.test(athleteId)) throw new IntervalsError('changed', 'Intervals.icu answered the sign-in in an unexpected way.', undefined, 'token response fields');
    const scope = typeof j?.scope === 'string' ? j.scope.split(/[,\s]+/).filter(Boolean) : [];
    return { accessToken: token, scope, athleteId };
  }

  /**
   * Planned workouts and races in a date range (local calendar days, inclusive), with Intervals.icu's resolved targets.
   * Events that cannot be read are skipped and counted; a response that is not a list is "changed".
   */
  async listEvents(token: string, athleteId: string, oldest: string, newest: string): Promise<IntervalsEvent[]> {
    const qs = new URLSearchParams({ oldest, newest, category: CATEGORIES.join(','), resolve: 'true' });
    const res = await this.request(`/api/v1/athlete/${encodeURIComponent(athleteId)}/events?${qs}`, { method: 'GET', auth: `Bearer ${token}` });
    if (res.status === 404) throw new IntervalsError('forbidden', 'Intervals.icu did not find this athlete for KROK.', undefined, 'HTTP 404');
    if (res.status >= 400) throw new IntervalsError('changed', 'Intervals.icu answered in an unexpected way.', undefined, `HTTP ${res.status}`);
    const j = await res.json().catch(() => undefined);
    if (!Array.isArray(j)) throw new IntervalsError('changed', 'Intervals.icu answered in an unexpected way.', undefined, 'events: not a list');
    const out: IntervalsEvent[] = [];
    for (const e of j) {
      const ok = e && typeof e === 'object' && (typeof e.id === 'number' || typeof e.id === 'string') && /^[A-Za-z0-9-]{1,40}$/.test(String(e.id))
        && typeof e.start_date_local === 'string' && DATE_LOCAL.test(e.start_date_local) && (CATEGORIES as readonly string[]).includes(e.category);
      if (ok) out.push(e as IntervalsEvent); else this.skipped++;
    }
    return out;
  }

  /**
   * Uploads one workout (FIT). 201: a new activity; 200: Intervals.icu already had this exact file. A 4xx it refuses is
   * "rejected" (not worth sending again); network errors and 5xx are "unavailable" (the file may have arrived).
   */
  async uploadActivity(token: string, fit: Uint8Array, o: { externalId: string }): Promise<UploadResult> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(fit)], { type: 'application/octet-stream' }), 'workout.fit');
    const qs = new URLSearchParams({ external_id: o.externalId });
    const res = await this.request(`/api/v1/athlete/0/activities?${qs}`, { method: 'POST', body: form, auth: `Bearer ${token}` });
    if (res.status >= 400) throw new IntervalsError('rejected', 'Intervals.icu did not accept the file.', undefined, `HTTP ${res.status}`);
    const j = await res.json().catch(() => null) as { activities?: { id?: unknown }[] } | null;
    const id = j?.activities?.[0]?.id;
    return { created: res.status === 201, activityId: typeof id === 'string' || typeof id === 'number' ? String(id) : null };
  }

  /** The athlete's activities between two local dates (inclusive), only the fields the duplicate check needs. */
  async activitiesAround(token: string, oldest: string, newest: string): Promise<ExistingActivity[]> {
    const qs = new URLSearchParams({ oldest, newest: `${newest}T23:59:59`, fields: AROUND_FIELDS.join(',') });
    const res = await this.request(`/api/v1/athlete/0/activities?${qs}`, { method: 'GET', auth: `Bearer ${token}` });
    if (res.status >= 400) throw new IntervalsError('changed', 'Intervals.icu answered in an unexpected way.', undefined, `HTTP ${res.status}`);
    const j = await res.json().catch(() => undefined);
    if (!Array.isArray(j)) throw new IntervalsError('changed', 'Intervals.icu answered in an unexpected way.', undefined, 'activities: not a list');
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return j.filter((a) => a && typeof a === 'object').map((a: Record<string, unknown>) => {
      const ms = typeof a.start_date === 'string' ? Date.parse(a.start_date) : NaN;
      return { startMs: Number.isFinite(ms) ? ms : null, startLocal: str(a.start_date_local), elapsedS: num(a.elapsed_time) ?? num(a.moving_time), externalId: str(a.external_id) };
    });
  }

  /** Updates one day's wellness metrics (restingHR, hrvSDNN, spO2). Never sends null fields. */
  async putWellness(token: string, date: string, payload: WellnessPayload, localDate?: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new IntervalsError('rejected', 'Invalid wellness date.', undefined, 'bad_date');
    const qs = localDate && /^\d{4}-\d{2}-\d{2}$/.test(localDate) ? `?${new URLSearchParams({ localDate })}` : '';
    const res = await this.request(`/api/v1/athlete/0/wellness/${encodeURIComponent(date)}${qs}`, {
      method: 'PUT',
      auth: `Bearer ${token}`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status >= 400) throw new IntervalsError('rejected', 'Intervals.icu did not accept the wellness update.', undefined, `HTTP ${res.status}`);
  }

  /** Revokes KROK's token at Intervals.icu. An already revoked token counts as done. */
  async revoke(token: string): Promise<void> {
    try {
      const res = await this.request('/api/v1/disconnect-app', { method: 'DELETE', auth: `Bearer ${token}` });
      if (res.status >= 400 && res.status !== 404) throw new IntervalsError('unavailable', 'Intervals.icu did not confirm the disconnect.', undefined, `HTTP ${res.status}`);
    } catch (err) {
      if (err instanceof IntervalsError && (err.code === 'unauthorized' || err.code === 'forbidden')) return;
      throw err;
    }
  }
}

export interface WellnessPayload {
  restingHR?: number;
  hrvSDNN?: number;
  spO2?: number;
}
