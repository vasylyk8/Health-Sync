/**
 * The only code that talks to Strava. KROK holds `activity:write` only and calls exactly these endpoints
 * (STRAVA_ENDPOINTS); nothing here can read activities, streams or profiles (Strava API Policy §5.3, docs/STRAVA.md).
 *
 * Nothing Strava returns is logged, and the upload answer is reduced at once to a KROK enum: the activity id and
 * Strava's error text are never kept.
 */

export const STRAVA_OAUTH_BASE = 'https://www.strava.com';
export const DEFAULT_API_BASE = 'https://www.strava.com/api/v3';
/** The scope KROK asks for: create activities, nothing else. */
export const STRAVA_SCOPE = 'activity:write';

/** Every Strava endpoint KROK may call (path patterns after the host). Tests assert nothing else is requested. */
export const STRAVA_ENDPOINTS = [
  { method: 'POST', path: /^\/oauth\/token$/ },
  { method: 'POST', path: /^\/oauth\/revoke$/ },
  // Retires 1 June 2027; only used when /oauth/revoke is not available.
  { method: 'POST', path: /^\/oauth\/deauthorize$/ },
  { method: 'POST', path: /^(\/api\/v3)?\/uploads$/ },
  { method: 'GET', path: /^(\/api\/v3)?\/uploads\/[0-9]+$/ },
] as const;

export function endpointAllowed(method: string, url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (!/(^|\.)strava\.com$/.test(u.hostname)) return false;
  return STRAVA_ENDPOINTS.some((e) => e.method === method && e.path.test(u.pathname));
}

export type StravaErrorCode =
  | 'unauthorized'   // 401: token revoked or expired; the user must reconnect
  | 'rate_limited'   // 429: try again after retryAfterMs
  | 'bad_request'    // 4xx other than the above: Strava refused the request
  | 'server'         // 5xx
  | 'network'        // no answer (connection failed or timed out)
  | 'changed';       // an answer KROK cannot read

export class StravaError extends Error {
  constructor(readonly code: StravaErrorCode, readonly status: number, readonly retryAfterMs?: number) {
    super(`Strava request failed: ${code}${status ? ` (${status})` : ''}.`);
  }
}

export interface TokenSet { accessToken: string; refreshToken: string; expiresAt: number }

/** What KROK keeps of an upload answer. */
export type UploadState =
  | { state: 'processing'; uploadId: string }
  | { state: 'processed' }
  | { state: 'duplicate' }
  | { state: 'failed'; reason: 'rejected' | 'deleted' };

export interface RateUsage { shortPct: number; dailyPct: number }

export interface StravaClientOptions {
  clientId: string;
  clientSecret: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Called with the rate-limit usage Strava reports on each answer (percent of the 15-min and daily limits). */
  onUsage?: (u: RateUsage) => void;
}

/** Milliseconds until the next 15-minute boundary (Strava's short window resets at :00, :15, :30, :45 UTC). */
export function untilNextQuarter(now: number): number {
  const q = 15 * 60_000;
  return q - (now % q) + 1_000;
}

function parseUsage(h: Headers): RateUsage | null {
  const limit = (h.get('x-ratelimit-limit') ?? '').split(',').map(Number);
  const usage = (h.get('x-ratelimit-usage') ?? '').split(',').map(Number);
  if (limit.length < 2 || usage.length < 2 || !limit.every((n) => n > 0) || !usage.every(Number.isFinite)) return null;
  return { shortPct: Math.round((100 * usage[0]!) / limit[0]!), dailyPct: Math.round((100 * usage[1]!) / limit[1]!) };
}

/** The athlete's id from a token answer or a webhook event (id_str preferred: ids outgrow 32 bits). */
export function readAthleteId(v: unknown): string | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
  if (typeof v === 'string') return /^[0-9]{1,20}$/.test(v) ? v : null;
  if (!v || typeof v !== 'object') return null;
  const a = v as Record<string, unknown>;
  return readAthleteId(a.id_str) ?? readAthleteId(a.id);
}

const DUPLICATE = /duplicate/i;

export function readUpload(body: unknown): UploadState {
  if (!body || typeof body !== 'object') throw new StravaError('changed', 0);
  const b = body as Record<string, unknown>;
  const id = typeof b.id_str === 'string' && /^[0-9]+$/.test(b.id_str) ? b.id_str : typeof b.id === 'number' && Number.isSafeInteger(b.id) ? String(b.id) : null;
  const error = typeof b.error === 'string' && b.error.trim() ? b.error : null;
  const status = typeof b.status === 'string' ? b.status : '';
  const hasActivity = (typeof b.activity_id === 'number' && b.activity_id > 0) || (typeof b.activity_id_str === 'string' && b.activity_id_str !== '');
  if (error) return DUPLICATE.test(error) ? { state: 'duplicate' } : { state: 'failed', reason: 'rejected' };
  if (/deleted/i.test(status)) return { state: 'failed', reason: 'deleted' };
  if (hasActivity || /ready/i.test(status)) return { state: 'processed' };
  if (!id) throw new StravaError('changed', 0);
  return { state: 'processing', uploadId: id };
}

export class StravaClient {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: StravaClientOptions) {
    this.apiBase = (opts.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  authorizeUrl(redirectUri: string, state: string): string {
    const q = new URLSearchParams({ client_id: this.opts.clientId, redirect_uri: redirectUri, response_type: 'code', approval_prompt: 'auto', scope: STRAVA_SCOPE, state });
    return `${STRAVA_OAUTH_BASE}/oauth/authorize?${q}`;
  }

  private async request(method: 'GET' | 'POST', url: string, init: { headers?: Record<string, string>; body?: BodyInit } = {}): Promise<Response> {
    if (!endpointAllowed(method, url)) throw new Error(`Strava endpoint not allowed: ${method} ${new URL(url).pathname}`);
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method, headers: init.headers, body: init.body, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error' });
    } catch {
      throw new StravaError('network', 0);
    }
    const usage = parseUsage(res.headers);
    if (usage) this.opts.onUsage?.(usage);
    if (res.ok) return res;
    if (res.status === 401) throw new StravaError('unauthorized', 401);
    if (res.status === 429) throw new StravaError('rate_limited', 429, untilNextQuarter(Date.now()));
    if (res.status >= 500) throw new StravaError('server', res.status);
    throw new StravaError('bad_request', res.status);
  }

  private async json(res: Response): Promise<Record<string, unknown>> {
    try { return await res.json() as Record<string, unknown>; } catch { throw new StravaError('changed', res.status); }
  }

  private readTokens(b: Record<string, unknown>): TokenSet {
    const accessToken = b.access_token, refreshToken = b.refresh_token, expiresAt = b.expires_at;
    if (typeof accessToken !== 'string' || typeof refreshToken !== 'string' || typeof expiresAt !== 'number') throw new StravaError('changed', 0);
    return { accessToken, refreshToken, expiresAt: expiresAt * 1000 };
  }

  /**
   * Exchanges the authorization code. Only the tokens, the granted scope and the athlete's id are read (the id only so
   * KROK can recognise Strava's deauthorization notice; it is hashed before storing). The rest of the athlete is dropped.
   */
  async exchangeCode(code: string): Promise<{ tokens: TokenSet; scope: string | null; athleteId: string | null }> {
    const body = new URLSearchParams({ client_id: this.opts.clientId, client_secret: this.opts.clientSecret, code, grant_type: 'authorization_code' });
    const b = await this.json(await this.request('POST', `${STRAVA_OAUTH_BASE}/oauth/token`, { body }));
    return { tokens: this.readTokens(b), scope: typeof b.scope === 'string' ? b.scope : null, athleteId: readAthleteId(b.athlete) };
  }

  /** Strava rotates the refresh token: the old one stops working as soon as this answers. */
  async refresh(refreshToken: string): Promise<TokenSet> {
    const body = new URLSearchParams({ client_id: this.opts.clientId, client_secret: this.opts.clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
    return this.readTokens(await this.json(await this.request('POST', `${STRAVA_OAUTH_BASE}/oauth/token`, { body })));
  }

  /**
   * Ends KROK's access for this athlete. Uses /oauth/revoke (the only endpoint after 1 June 2027) and falls back to the
   * older /oauth/deauthorize while it exists. A token Strava no longer knows counts as revoked.
   */
  async revoke(tokens: { accessToken: string; refreshToken: string }): Promise<void> {
    const basic = Buffer.from(`${this.opts.clientId}:${this.opts.clientSecret}`).toString('base64');
    try {
      await this.request('POST', `${STRAVA_OAUTH_BASE}/oauth/revoke`, {
        headers: { Authorization: `Basic ${basic}` },
        body: new URLSearchParams({ token: tokens.refreshToken, token_type_hint: 'refresh_token' }),
      });
      return;
    } catch (err) {
      if (err instanceof StravaError && (err.code === 'unauthorized' || (err.code === 'bad_request' && err.status === 400))) return;
      if (!(err instanceof StravaError && err.code === 'bad_request' && err.status === 404)) throw err;
    }
    try {
      await this.request('POST', `${STRAVA_OAUTH_BASE}/oauth/deauthorize`, { body: new URLSearchParams({ access_token: tokens.accessToken }) });
    } catch (err) {
      if (err instanceof StravaError && err.code === 'unauthorized') return;
      throw err;
    }
  }

  /** Sends one FIT file. Never retried here: a lost answer may mean Strava has it (the caller decides). */
  async upload(accessToken: string, fit: Buffer, opts: { externalId: string; trainer: boolean; name?: string; description?: string }): Promise<UploadState> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(fit)], { type: 'application/octet-stream' }), `${opts.externalId}.fit`);
    form.set('data_type', 'fit');
    form.set('external_id', opts.externalId);
    if (opts.trainer) form.set('trainer', '1');
    if (opts.name) form.set('name', opts.name);
    if (opts.description) form.set('description', opts.description);
    const res = await this.request('POST', `${this.apiBase}/uploads`, { headers: { Authorization: `Bearer ${accessToken}` }, body: form });
    return readUpload(await this.json(res));
  }

  async uploadStatus(accessToken: string, uploadId: string): Promise<UploadState> {
    if (!/^[0-9]{1,24}$/.test(uploadId)) throw new StravaError('changed', 0);
    const res = await this.request('GET', `${this.apiBase}/uploads/${uploadId}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    return readUpload(await this.json(res));
  }
}
