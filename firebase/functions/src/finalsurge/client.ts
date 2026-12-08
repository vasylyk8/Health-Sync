/**
 * Read-only client for Final Surge's web-app API (https://beta.finalsurge.com/api).
 *
 * Final Surge has no public API. These are the endpoints its own web app uses; they are undocumented and can change
 * without notice, so every field is read defensively and anything unexpected becomes a FinalSurgeError('changed').
 * The owner chose to use them while asking Final Surge for official access (see docs/FINAL_SURGE.md).
 *
 * Never log anything this module receives: responses contain planned training and the login contains a password.
 */

export const FINAL_SURGE_API = 'https://beta.finalsurge.com/api';

export type FinalSurgeErrorCode =
  /** Email or password rejected at login. The user has to reconnect. */
  | 'bad_login'
  /** A stored session token stopped working; a fresh login may fix it. */
  | 'unauthorized'
  /** Final Surge asked us to slow down (retryAfterMs set when it said for how long). */
  | 'rate_limited'
  /** Final Surge or the network failed (5xx, timeout, DNS). Worth retrying later. */
  | 'unavailable'
  /** The answer did not have the shape we expect: Final Surge changed its API. */
  | 'changed';

export class FinalSurgeError extends Error {
  constructor(readonly code: FinalSurgeErrorCode, message: string, readonly retryAfterMs?: number) { super(message); }
}

export interface FinalSurgeSession { token: string; userKey: string }

/** One row of the planned-workout list, as Final Surge sent it, plus the fields we rely on. */
export interface WorkoutRow { key: string; date: string; raw: Record<string, unknown> }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** First present value among several spellings (the API mixes PascalCase, camelCase and snake_case). */
export function pick(o: Obj, keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
}

/** Unwraps `{ data: ... }`-style envelopes. */
function unwrap(json: unknown): unknown {
  let cur = json;
  for (let i = 0; i < 3 && isObj(cur); i++) {
    const inner = pick(cur, ['data', 'Data', 'result', 'Result']);
    if (inner === undefined) break;
    cur = inner;
  }
  return cur;
}

function failed(json: unknown): boolean {
  return isObj(json) && (json.success === false || json.Success === false);
}

const DATE_RE = /^(\d{4}-\d{2}-\d{2})/;

/** Calendar date (YYYY-MM-DD) as Final Surge wrote it. Never converted through a timezone: a plan belongs to a calendar day. */
export function calendarDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = DATE_RE.exec(v.trim());
  if (m?.[1]) return m[1];
  // US-style dates (M/D/YYYY) as some older endpoints return.
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v.trim());
  if (us?.[1] && us[2] && us[3]) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  return null;
}

export function parseRow(row: unknown): WorkoutRow | null {
  if (!isObj(row)) return null;
  const key = pick(row, ['WorkoutKey', 'workoutKey', 'workout_key', 'WorkoutId', 'workoutId', 'Key', 'key']);
  const date = calendarDate(pick(row, ['WorkoutDay', 'workoutDay', 'WorkoutDate', 'workoutDate', 'ScheduledDate', 'scheduledDate', 'Date', 'date']));
  if ((typeof key !== 'string' && typeof key !== 'number') || !date) return null;
  const k = String(key);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(k)) return null;
  return { key: k, date, raw: row };
}

export interface ClientOptions {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

export class FinalSurgeClient {
  private readonly fetchImpl: typeof fetch;
  private readonly base: string;
  private readonly timeoutMs: number;
  /** Requests made by this instance (for cost and rate monitoring). */
  calls = 0;

  constructor(opts: ClientOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.base = (opts.baseUrl ?? FINAL_SURGE_API).replace(/\/$/, '');
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  private async request(method: 'GET' | 'POST', path: string, opts: { token?: string; query?: Record<string, string>; body?: object }): Promise<unknown> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'KROK' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    this.calls++;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error' });
    } catch {
      throw new FinalSurgeError('unavailable', 'Final Surge could not be reached.');
    }
    if (res.status === 401 || res.status === 403) throw new FinalSurgeError('unauthorized', `Final Surge answered ${res.status}.`);
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      throw new FinalSurgeError('rate_limited', 'Final Surge asked to slow down.', Number.isFinite(after) && after > 0 ? Math.min(after, 86_400) * 1000 : undefined);
    }
    if (res.status >= 500) throw new FinalSurgeError('unavailable', `Final Surge answered ${res.status}.`);
    if (!res.ok) throw new FinalSurgeError('changed', `Final Surge answered ${res.status}.`);
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new FinalSurgeError('changed', 'Final Surge did not answer with JSON.'); }
  }

  /** Logs in. Throws 'bad_login' when Final Surge rejects the email or password. */
  async login(email: string, password: string): Promise<FinalSurgeSession> {
    let json: unknown;
    try {
      json = await this.request('POST', '/login', { body: { email, password, deviceManufacturer: '', deviceModel: 'KROK', deviceOperatingSystem: 'server', deviceUniqueIdentifier: '' } });
    } catch (err) {
      if (err instanceof FinalSurgeError && (err.code === 'unauthorized' || err.code === 'changed')) throw new FinalSurgeError('bad_login', 'Final Surge did not accept this email and password.');
      throw err;
    }
    if (failed(json)) throw new FinalSurgeError('bad_login', 'Final Surge did not accept this email and password.');
    const body = unwrap(json);
    const sources = [body, json].filter(isObj);
    let token: unknown, userKey: unknown;
    for (const s of sources) {
      token ??= pick(s, ['token', 'Token', 'accessToken', 'AccessToken', 'access_token']);
      userKey ??= pick(s, ['user_key', 'userKey', 'UserKey', 'userkey', 'key', 'Key']);
    }
    if (typeof token !== 'string' || !token || (typeof userKey !== 'string' && typeof userKey !== 'number')) {
      throw new FinalSurgeError('changed', 'Final Surge login answer had no token or user key.');
    }
    return { token, userKey: String(userKey) };
  }

  /** Planned and completed workouts on calendar days start..end (inclusive, YYYY-MM-DD). */
  async listWorkouts(s: FinalSurgeSession, start: string, end: string): Promise<WorkoutRow[]> {
    const json = await this.request('GET', '/WorkoutList', { token: s.token, query: { scope: 'USER', scopekey: s.userKey, startdate: start, enddate: end, ishistory: 'false', completedonly: 'false' } });
    if (failed(json)) throw new FinalSurgeError('changed', 'Final Surge refused the workout list.');
    const body = unwrap(json);
    if (!Array.isArray(body)) throw new FinalSurgeError('changed', 'Final Surge workout list was not a list.');
    const rows: WorkoutRow[] = [];
    for (const r of body) {
      const row = parseRow(r);
      if (!row) throw new FinalSurgeError('changed', 'A Final Surge workout had no key or date.');
      if (row.date >= start && row.date <= end) rows.push(row);
    }
    return rows;
  }

  /** The structured steps (warm-up, repeats, targets) of one workout, as Final Surge sent them. */
  async getWorkoutSteps(s: FinalSurgeSession, workoutKey: string): Promise<unknown> {
    const json = await this.request('GET', '/WorkoutBuilderGet', { token: s.token, query: { scope: 'USER', scopekey: s.userKey, workout_key: workoutKey, array: 'true', newobject: 'true' } });
    if (failed(json)) return null; // A workout without structured steps.
    return unwrap(json) ?? null;
  }
}
