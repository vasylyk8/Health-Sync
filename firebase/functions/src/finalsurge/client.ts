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
  /**
   * `detail` is safe to log: an HTTP status, a fixed reason word, or the FIELD NAMES of what Final Surge sent
   * (via fieldNames), never a value.
   */
  constructor(readonly code: FinalSurgeErrorCode, message: string, readonly retryAfterMs?: number, readonly detail?: string) { super(message); }
}

/**
 * Field names of an object, for diagnosing a changed API without logging values. Keys that could themselves be data
 * (dates, ids, anything not shaped like an identifier) are dropped.
 */
export function fieldNames(v: unknown): string {
  if (Array.isArray(v)) return `array(${v.length})`;
  if (!isObj(v)) return v === null ? 'null' : typeof v;
  return Object.keys(v).filter((k) => /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(k)).sort().slice(0, 40).join(',');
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

/** The workout list inside a list answer: the array itself, a named list field, or the only array field. */
function listIn(json: unknown): unknown[] | null {
  const body = unwrap(json);
  if (Array.isArray(body)) return body;
  if (!isObj(body)) return null;
  const named = pick(body, ['workouts', 'Workouts', 'items', 'Items', 'list', 'List', 'records', 'Records']);
  if (Array.isArray(named)) return named;
  const arrays = Object.values(body).filter(Array.isArray);
  return arrays.length === 1 ? arrays[0] as unknown[] : null;
}

/**
 * Drops fields that change on every request without the plan changing: signed links (MapURL and profile pictures,
 * which also point at a route or a face we do not need) and per-call envelope ids. Hashing and storage both use this.
 */
export function withoutVolatile(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutVolatile);
  if (!isObj(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !/url$/i.test(k) && k !== 'call_id' && k !== 'server_time').map(([k, x]) => [k, withoutVolatile(x)]));
}

/** The structured steps inside a WorkoutBuilderGet answer, or null when the workout has none ({ success, data: null }). */
export function stepsOf(json: unknown): unknown {
  if (json === null || json === undefined || failed(json)) return null;
  if (isObj(json) && ('data' in json || 'Data' in json) && (json.data ?? json.Data ?? null) === null) return null;
  return withoutVolatile(unwrap(json)) ?? null;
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
  // ASP.NET JSON dates: /Date(1733011200000)/ or /Date(1733011200000-0500)/; the offset gives the local calendar day.
  const ms = /^\/Date\((-?\d+)([+-]\d{4})?\)\/$/.exec(v.trim());
  if (ms?.[1]) {
    const off = ms[2] ? (ms[2].startsWith('-') ? -1 : 1) * (Number(ms[2].slice(1, 3)) * 60 + Number(ms[2].slice(3, 5))) * 60_000 : 0;
    const d = new Date(Number(ms[1]) + off);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  // US-style dates (M/D/YYYY) as some older endpoints return.
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v.trim());
  if (us?.[1] && us[2] && us[3]) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  return null;
}

export function parseRow(row: unknown): WorkoutRow | null {
  if (!isObj(row)) return null;
  const key = pick(row, ['WorkoutKey', 'workoutKey', 'workout_key', 'workoutkey', 'WorkoutId', 'workoutId', 'workout_id', 'Key', 'key', 'Id', 'id', 'ID']);
  const date = calendarDate(pick(row, [
    'WorkoutDay', 'workoutDay', 'workout_day', 'WorkoutDate', 'workoutDate', 'workout_date', 'workoutdate',
    'ScheduledDate', 'scheduledDate', 'scheduled_date', 'Date', 'date', 'Day', 'day', 'StartDate', 'startDate', 'start_date',
  ]));
  if ((typeof key !== 'string' && typeof key !== 'number') || !date) return null;
  const k = String(key);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(k)) return null;
  return { key: k, date, raw: withoutVolatile(row) as Obj };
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
  /** List rows skipped because they had no usable key or date (a sync that skipped rows deletes nothing). */
  skipped = 0;
  /** Field names of the last skipped row, for the sync log. */
  skippedFields = '';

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
    if (!res.ok) throw new FinalSurgeError('changed', `Final Surge answered ${res.status}.`, undefined, `${path} status ${res.status}`);
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new FinalSurgeError('changed', 'Final Surge did not answer with JSON.', undefined, `${path} not json`); }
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
    if (failed(json)) throw new FinalSurgeError('changed', 'Final Surge refused the workout list.', undefined, `refused: ${fieldNames(json)}`);
    const body = listIn(json);
    if (!body) throw new FinalSurgeError('changed', 'Final Surge workout list was not a list.', undefined, `not a list: ${fieldNames(json)} / ${fieldNames(unwrap(json))}`);
    const rows: WorkoutRow[] = [];
    let bad = 0, badFields = '';
    for (const r of body) {
      const row = parseRow(r);
      // Rows without a key or date (rest days, notes, a new kind of entry) are skipped, not fatal.
      if (!row) { bad++; badFields = fieldNames(r); continue; }
      if (row.date >= start && row.date <= end) rows.push(row);
    }
    // The sync treats "rows came back but none could be read" as a changed format.
    if (bad) { this.skipped += bad; this.skippedFields = badFields; }
    return rows;
  }

  /** The structured steps (warm-up, repeats, targets) of one workout, as Final Surge sent them. */
  async getWorkoutSteps(s: FinalSurgeSession, workoutKey: string): Promise<unknown> {
    const json = await this.request('GET', '/WorkoutBuilderGet', { token: s.token, query: { scope: 'USER', scopekey: s.userKey, workout_key: workoutKey, array: 'true', newobject: 'true' } });
    return stepsOf(json); // null for a workout without structured steps.
  }
}
