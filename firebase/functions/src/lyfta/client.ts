/**
 * Lyfta OAuth 2.0 + PKCE and personal API v1 client.
 * Official docs: https://my.lyfta.app/developers, https://my.lyfta.app/openapi.json,
 * https://api.lyftadev.com/v2/.well-known/oauth-authorization-server.
 *
 * Never logs tokens, headers, or response bodies.
 */

export const LYFTA_API_BASE = 'https://my.lyfta.app';
export const LYFTA_OAUTH_BASE = 'https://api.lyftadev.com/v2';

export type LyftaErrorCode = 'auth' | 'rate_limited' | 'server' | 'network' | 'changed';

export class LyftaError extends Error {
  constructor(
    readonly code: LyftaErrorCode,
    message: string,
    readonly detail?: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

export interface LyftaGrant {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope: string[];
}

export interface LyftaSetRaw {
  id?: string | number | null;
  weight?: string | number | null;
  reps?: string | number | null;
  rir?: string | number | null;
  rpe?: string | number | null;
  duration?: string | number | null;
  distance?: string | number | null;
  set_type_id?: string | number | null;
  is_completed?: boolean | null;
  record_type?: string | null;
  record_level?: string | null;
  record_value?: string | number | null;
  estimated_rm?: string | number | null;
  estimated_1rm?: string | number | null;
}

export interface LyftaExerciseRaw {
  exercise_id?: string | number | null;
  /** Intentional double-c spelling in Lyfta's live API (documented in /openapi.json). */
  excercise_name?: string | null;
  exercise_name?: string | null;
  exercise_type?: string | null;
  exercise_rest_time?: string | number | null;
  sets?: LyftaSetRaw[] | null;
}

export interface LyftaWorkoutRaw {
  id?: string | number | null;
  title?: string | null;
  body_weight?: string | number | null;
  weight_unit?: string | null;
  workout_duration?: string | number | null;
  workout_perform_date?: string | null;
  total_volume?: string | number | null;
  totalLiftedWeight?: string | number | null;
  exercises?: LyftaExerciseRaw[] | null;
}

export interface LyftaWorkoutListPage {
  workouts: LyftaWorkoutRaw[];
  currentPage: number;
  totalPages: number;
  totalRecords: number;
}

export interface LyftaWorkoutSummaryRaw {
  id?: string | number | null;
  workout_perform_date?: string | null;
}

export interface LyftaSummaryPage {
  workouts: LyftaWorkoutSummaryRaw[];
  currentPage: number;
  totalPages: number;
  totalRecords: number;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(Math.ceil(secs), 3600);
  const at = Date.parse(header);
  if (Number.isFinite(at)) return Math.min(Math.max(0, Math.ceil((at - Date.now()) / 1000)), 3600);
  return undefined;
}

function parseScopes(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === 'string' && s.length > 0);
  if (typeof raw === 'string') return raw.split(/[\s,]+/).filter(Boolean);
  return [];
}

function numOr(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export class LyftaClient {
  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly apiBase = LYFTA_API_BASE,
    private readonly oauthBase = LYFTA_OAUTH_BASE,
  ) {}

  async exchangeCode(args: {
    clientId: string;
    clientSecret?: string;
    redirectUri: string;
    code: string;
    verifier: string;
  }): Promise<LyftaGrant> {
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: args.clientId,
      redirect_uri: args.redirectUri,
      code: args.code,
      code_verifier: args.verifier,
    });
    if (args.clientSecret) form.set('client_secret', args.clientSecret);
    return this.tokenRequest(form);
  }

  async refreshToken(args: {
    clientId: string;
    clientSecret?: string;
    refreshToken: string;
  }): Promise<LyftaGrant> {
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: args.clientId,
      refresh_token: args.refreshToken,
    });
    if (args.clientSecret) form.set('client_secret', args.clientSecret);
    return this.tokenRequest(form);
  }

  private async tokenRequest(form: URLSearchParams): Promise<LyftaGrant> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.oauthBase}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new LyftaError('network', 'Could not reach Lyfta.');
    }
    if (res.status === 429) throw new LyftaError('rate_limited', 'Lyfta rate limited the request.', undefined, parseRetryAfter(res.headers.get('retry-after')));
    if (res.status >= 500) throw new LyftaError('server', `Lyfta OAuth returned ${res.status}.`);
    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new LyftaError('changed', `Lyfta OAuth returned non-JSON (${res.status}).`, 'non_json');
    }
    if (!res.ok) {
      const err = typeof body.error === 'string' ? body.error : '';
      if (res.status === 400 || res.status === 401 || res.status === 403 || err === 'invalid_grant' || err === 'invalid_token') {
        throw new LyftaError('auth', 'Lyfta rejected the authorization.', err || String(res.status));
      }
      throw new LyftaError('changed', `Lyfta OAuth failed with ${res.status}.`, err || String(res.status));
    }
    if (typeof body.access_token !== 'string' || !body.access_token) {
      throw new LyftaError('changed', 'Lyfta OAuth response missing access_token.', 'missing_access_token');
    }
    const expiresIn = numOr(body.expires_in, 3600);
    return {
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : null,
      expiresIn: expiresIn > 0 ? expiresIn : 3600,
      scope: parseScopes(body.scope),
    };
  }

  /** Best-effort OAuth token revocation on disconnect or account deletion. */
  async revoke(token: string, clientId: string, clientSecret?: string): Promise<void> {
    if (!token) return;
    const form = new URLSearchParams({ token, client_id: clientId });
    if (clientSecret) form.set('client_secret', clientSecret);
    try {
      await this.fetchImpl(`${this.oauthBase}/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // Best-effort revocation; local purge still completes.
    }
  }

  private async apiGet(accessToken: string, path: string, params: Record<string, string | number | undefined>): Promise<Record<string, unknown>> {
    const url = new URL(path, this.apiBase);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new LyftaError('network', 'Could not reach Lyfta API.');
    }
    if (res.status === 401 || res.status === 403) throw new LyftaError('auth', 'Lyfta token expired or revoked.', String(res.status));
    if (res.status === 429) throw new LyftaError('rate_limited', 'Lyfta rate limit reached.', undefined, parseRetryAfter(res.headers.get('retry-after')));
    if (res.status >= 500) throw new LyftaError('server', `Lyfta API returned ${res.status}.`);
    if (!res.ok) throw new LyftaError('changed', `Lyfta API returned ${res.status}.`, String(res.status));
    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new LyftaError('changed', 'Lyfta API returned non-JSON.', 'non_json');
    }
    // Known Lyfta quirk: HTTP 200 with { status: false }.
    if (body.status === false) {
      throw new LyftaError('changed', 'Lyfta API returned status=false.', 'status_false');
    }
    return body;
  }

  async listWorkouts(accessToken: string, opts: { page?: number; limit?: number; from?: string; to?: string } = {}): Promise<LyftaWorkoutListPage> {
    const body = await this.apiGet(accessToken, '/api/v1/workouts', {
      limit: opts.limit ?? 100,
      page: opts.page ?? 1,
      from: opts.from,
      to: opts.to,
    });
    if (!Array.isArray(body.workouts)) throw new LyftaError('changed', 'Lyfta workouts response missing array.', 'missing_workouts');
    const currentPage = Math.max(1, Math.trunc(numOr(body.current_page, opts.page ?? 1)));
    const totalPages = Math.max(0, Math.trunc(numOr(body.total_pages, body.workouts.length > 0 ? currentPage : 0)));
    const totalRecords = Math.max(0, Math.trunc(numOr(body.total_records, body.workouts.length)));
    return { workouts: body.workouts as LyftaWorkoutRaw[], currentPage, totalPages, totalRecords };
  }

  async listWorkoutSummaries(accessToken: string, opts: { page?: number; limit?: number } = {}): Promise<LyftaSummaryPage> {
    const body = await this.apiGet(accessToken, '/api/v1/workouts/summary', {
      limit: opts.limit ?? 1000,
      page: opts.page ?? 1,
    });
    if (!Array.isArray(body.workouts)) throw new LyftaError('changed', 'Lyfta summary response missing array.', 'missing_workouts');
    const currentPage = Math.max(1, Math.trunc(numOr(body.current_page, opts.page ?? 1)));
    const totalPages = Math.max(0, Math.trunc(numOr(body.total_pages, body.workouts.length > 0 ? currentPage : 0)));
    const totalRecords = Math.max(0, Math.trunc(numOr(body.total_records, body.workouts.length)));
    return { workouts: body.workouts as LyftaWorkoutSummaryRaw[], currentPage, totalPages, totalRecords };
  }
}
