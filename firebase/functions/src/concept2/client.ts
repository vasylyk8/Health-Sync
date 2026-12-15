/**
 * The few Concept2 Logbook API calls KROK makes, read-only towards the user's results:
 * - POST https://log.concept2.com/oauth/access_token   (authorization_code or refresh_token -> access + refresh tokens)
 * - GET  https://log.concept2.com/api/users/me/results (paginated workout results, scope results:read only)
 *
 * Official docs: https://log.concept2.com/developers/documentation/
 * Tokens never appear in errors or logs; error details are an HTTP status or fixed words only.
 */
export const CONCEPT2_BASE = 'https://log.concept2.com';
const ACCEPT = 'application/vnd.c2logbook.v1+json';
const USER_AGENT = 'KROK/1.0 (+https://krok-1d60a.web.app; support@2ndopinions.ai)';
const TIMEOUT_MS = 20_000;

export type Concept2ErrorCode = 'unauthorized' | 'forbidden' | 'rate_limited' | 'unavailable' | 'changed' | 'bad_grant';

export class Concept2Error extends Error {
  constructor(readonly code: Concept2ErrorCode, message: string, readonly retryAfterMs?: number, readonly detail?: string) {
    super(message);
    this.name = 'Concept2Error';
  }
}

export interface Concept2TokenGrant {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms when the access token expires. */
  expiresAt: number;
}

export interface Concept2HeartRate {
  average?: number | null;
  min?: number | null;
  max?: number | null;
  ending?: number | null;
  rest?: number | null;
  recovery?: number | null;
  zones?: {
    time?: Record<string, number | null> | null;
  } | null;
}

export interface Concept2SplitOrInterval {
  distance?: number | null;
  time?: number | null;
  stroke_rate?: number | null;
  calories_total?: number | null;
  wattminutes_total?: number | null;
  heart_rate?: Concept2HeartRate | null;
  type?: string | null;
  rest_time?: number | null;
  rest_distance?: number | null;
  machine?: string | null;
}

export interface Concept2Result {
  id: number | string;
  date: string;
  timezone?: string | null;
  date_utc?: string | null;
  distance?: number | null;
  type: string;
  time: number;
  workout_type?: string | null;
  source?: string | null;
  weight_class?: string | null;
  verified?: boolean | null;
  ranked?: boolean | null;
  stroke_rate?: number | null;
  stroke_count?: number | null;
  calories_total?: number | null;
  wattminutes_total?: number | null;
  drag_factor?: number | null;
  rest_distance?: number | null;
  rest_time?: number | null;
  heart_rate?: Concept2HeartRate | null;
  workout?: {
    splits?: Concept2SplitOrInterval[] | null;
    intervals?: Concept2SplitOrInterval[] | null;
  } | null;
}

export interface Concept2ResultsPage {
  results: Concept2Result[];
  currentPage: number;
  totalPages: number;
  total: number;
}

export class Concept2Client {
  calls = 0;
  /** Results dropped because they lacked a valid id, date, type or time (counted, never silently). */
  skipped = 0;

  constructor(private readonly fetchFn: typeof fetch = fetch, private readonly base = CONCEPT2_BASE, private readonly now: () => number = Date.now) {}

  private async request(path: string, init: RequestInit & { auth?: string }): Promise<Response> {
    this.calls++;
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: ACCEPT,
      ...(init.headers as Record<string, string> | undefined),
    };
    if (init.auth) headers.Authorization = init.auth;
    let res: Response;
    try {
      res = await this.fetchFn(this.base + path, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new Concept2Error('unavailable', 'Concept2 could not be reached.', undefined, 'network');
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      throw new Concept2Error('rate_limited', 'Concept2 asked KROK to slow down.', Number.isFinite(after) && after > 0 ? after * 1000 : undefined, 'HTTP 429');
    }
    if (res.status === 401) throw new Concept2Error('unauthorized', 'Concept2 no longer accepts KROK\'s access.', undefined, 'HTTP 401');
    if (res.status === 403) throw new Concept2Error('forbidden', 'Concept2 refused this request.', undefined, 'HTTP 403');
    if (res.status >= 500) throw new Concept2Error('unavailable', 'Concept2 is having trouble.', undefined, `HTTP ${res.status}`);
    return res;
  }

  private async parseTokenResponse(res: Response, forRefresh: boolean): Promise<Concept2TokenGrant> {
    if (res.status >= 400) {
      const j = await res.json().catch(() => null) as { error?: unknown } | null;
      const err = typeof j?.error === 'string' ? j.error : '';
      // On refresh, invalid_grant / invalid_credentials / access_denied mean the user revoked access or the 1-year refresh token expired.
      if (forRefresh && (err === 'invalid_grant' || err === 'invalid_credentials' || err === 'access_denied' || res.status === 400)) {
        throw new Concept2Error('unauthorized', 'Concept2 no longer accepts KROK\'s access.', undefined, err || `HTTP ${res.status}`);
      }
      throw new Concept2Error('bad_grant', 'Concept2 did not accept the sign-in.', undefined, `HTTP ${res.status}`);
    }
    const j = await res.json().catch(() => null) as {
      access_token?: unknown; refresh_token?: unknown; expires_in?: unknown;
    } | null;
    const accessToken = typeof j?.access_token === 'string' ? j.access_token : '';
    const refreshToken = typeof j?.refresh_token === 'string' ? j.refresh_token : '';
    const expiresIn = typeof j?.expires_in === 'number' && Number.isFinite(j.expires_in) && j.expires_in > 0 ? j.expires_in : 0;
    if (!accessToken || !refreshToken || !expiresIn) {
      throw new Concept2Error('changed', 'Concept2 answered the sign-in in an unexpected way.', undefined, 'token response fields');
    }
    return { accessToken, refreshToken, expiresAt: this.now() + expiresIn * 1000 };
  }

  /** Exchanges an authorization code for access and refresh tokens. */
  async exchangeCode(o: { clientId: string; clientSecret: string; redirectUri: string; code: string; scope: string }): Promise<Concept2TokenGrant> {
    const body = new URLSearchParams({
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: 'authorization_code',
      redirect_uri: o.redirectUri,
      code: o.code,
      scope: o.scope,
    });
    const res = await this.request('/oauth/access_token', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    });
    return this.parseTokenResponse(res, false);
  }

  /** Exchanges a refresh token for a new access token and rotated refresh token. */
  async refreshToken(o: { clientId: string; clientSecret: string; refreshToken: string; scope: string }): Promise<Concept2TokenGrant> {
    const body = new URLSearchParams({
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: o.refreshToken,
      scope: o.scope,
    });
    const res = await this.request('/oauth/access_token', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    });
    return this.parseTokenResponse(res, true);
  }

  /** Lists one page of the authenticated user's Logbook results (`GET /api/users/me/results`). */
  async listResults(
    accessToken: string,
    opts: { from?: string; to?: string; updatedAfter?: string; page?: number; number?: number } = {},
  ): Promise<Concept2ResultsPage> {
    const qs = new URLSearchParams();
    if (opts.from) qs.set('from', opts.from);
    if (opts.to) qs.set('to', opts.to);
    if (opts.updatedAfter) qs.set('updated_after', opts.updatedAfter);
    if (opts.number) qs.set('number', String(opts.number));
    if (opts.page && opts.page > 1) qs.set('page', String(opts.page));
    const q = qs.toString();
    const res = await this.request(`/api/users/me/results${q ? `?${q}` : ''}`, {
      method: 'GET',
      auth: `Bearer ${accessToken}`,
    });
    if (res.status >= 400) throw new Concept2Error('changed', 'Concept2 answered in an unexpected way.', undefined, `HTTP ${res.status}`);
    const j = await res.json().catch(() => null) as {
      data?: unknown;
      meta?: { pagination?: { current_page?: unknown; total_pages?: unknown; total?: unknown } };
    } | null;
    if (!j || !Array.isArray(j.data)) throw new Concept2Error('changed', 'Concept2 answered in an unexpected way.', undefined, 'results: not a list');
    const results: Concept2Result[] = [];
    for (const item of j.data) {
      if (isValidResult(item)) results.push(item);
      else this.skipped++;
    }
    const pag = j.meta?.pagination;
    const currentPage = typeof pag?.current_page === 'number' && pag.current_page >= 1 ? pag.current_page : (opts.page ?? 1);
    const totalPages = typeof pag?.total_pages === 'number' && pag.total_pages >= 1 ? pag.total_pages : currentPage;
    const total = typeof pag?.total === 'number' && pag.total >= 0 ? pag.total : results.length;
    return { results, currentPage, totalPages, total };
  }
}

function isValidResult(x: unknown): x is Concept2Result {
  if (!x || typeof x !== 'object') return false;
  const r = x as Record<string, unknown>;
  const idOk = (typeof r.id === 'number' && Number.isInteger(r.id) && r.id > 0) || (typeof r.id === 'string' && /^[0-9A-Za-z._-]{1,64}$/.test(r.id));
  const dateOk = typeof r.date === 'string' && r.date.length >= 10;
  const typeOk = typeof r.type === 'string' && r.type.trim().length > 0;
  const timeOk = typeof r.time === 'number' && Number.isFinite(r.time) && r.time >= 0;
  return idOk && dateOk && typeOk && timeOk;
}
