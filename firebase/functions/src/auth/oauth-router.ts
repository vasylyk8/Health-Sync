import express, { type Request } from 'express';
import { mcpAuthRouter, createOAuthMetadata } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { InvalidClientError, InvalidRequestError, OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { KrokOAuth, OAUTH_SCOPES, CONSENT_COOKIE, DEVICE_GRANT_TYPE } from './oauth.js';
import type { RateLimiter } from './tokens.js';
import { log } from '../log.js';

export interface LoginIdentity { uid: string; apple: boolean; reviewer: boolean }
const cookie = (req: Request): string => {
  const found = String(req.headers.cookie ?? '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${CONSENT_COOKIE}=`));
  return found?.slice(CONSENT_COOKIE.length + 1) ?? '';
};
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ipKey = (req: Request) => (req.ip ?? req.socket.remoteAddress ?? 'unknown').replace(/[^a-zA-Z0-9]/g, '_');

function parseOptionalResource(value: unknown): URL | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value) throw new InvalidRequestError('resource must match the canonical KROK MCP endpoint.');
  try { return new URL(value); } catch { throw new InvalidRequestError('resource must match the canonical KROK MCP endpoint.'); }
}

/** `onConnected` is told (best effort) when an assistant connection was approved, for the Android demand test's counts. */
export function createOAuthRouter(provider: KrokOAuth, verifyLogin: (token: string) => Promise<LoginIdentity>, limiter: RateLimiter,
  onConnected?: (request: string) => Promise<void>) {
  const app = express();
  app.disable('x-powered-by');
  // Cloud Run appends a trusted hop. Do not trust the leftmost, client-supplied IP.
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(async (req, res, next) => {
    try {
      // Firebase has already parsed bodies, so express's parser limit alone is insufficient.
      if ((req as Request & { rawBody?: Buffer }).rawBody?.length && (req as Request & { rawBody: Buffer }).rawBody.length > 8192) {
        res.status(413).json({ error: 'invalid_request', message: 'Request is too large.' }); return;
      }
      if (!await limiter.hit(`oauth_${ipKey(req)}`, 100, 60_000)) {
        res.setHeader('Retry-After', '60');
        res.status(429).json({ error: 'temporarily_unavailable', error_description: 'Too many requests. Try again in a minute.', message: 'Too many requests. Try again in a minute.' }); return;
      }
      next();
    } catch (error) { next(error); }
  });
  // Rejected token, revoke, registration and device-auth calls are otherwise invisible. Log only the endpoint, status,
  // grant type, whether the client sent `resource`, and scope names; never credentials or device/user codes.
  app.use((req, res, next) => {
    const op = req.path;
    if (['/token', '/revoke', '/register', '/oauth/device_authorization'].includes(op)) {
      res.on('finish', () => {
        if (res.statusCode < 400 || res.locals.quietOAuthPoll) return;
        const body = isPlainObject(req.body) ? req.body : {};
        log.warn('oauth request rejected', { op, status: res.statusCode,
          code: typeof body.grant_type === 'string' ? body.grant_type : undefined,
          note: `resource=${body.resource !== undefined} scope=${typeof body.scope === 'string' ? body.scope : ''}` });
      });
    }
    next();
  });
  // A refused authorization goes back to the assistant as a redirect and is otherwise invisible. Log the reason and the
  // request's shape only: never state, code_challenge or client values.
  app.use('/authorize', (req, res, next) => {
    res.on('finish', () => {
      const location = res.getHeader('location');
      if (res.statusCode === 302 && typeof location === 'string' && location.startsWith(provider.issuer)) return;
      let error = '', reason = '';
      try { const u = new URL(String(location ?? '')); error = u.searchParams.get('error') ?? ''; reason = u.searchParams.get('error_description') ?? ''; } catch { /* not a redirect */ }
      const q = req.query as Record<string, unknown>, str = (v: unknown) => (typeof v === 'string' ? v : '');
      log.warn('oauth authorize rejected', { status: res.statusCode, code: error, reason,
        note: `scope=${str(q.scope).slice(0, 300)} resource=${str(q.resource)} response_type=${str(q.response_type)} pkce=${str(q.code_challenge_method)} challengeLen=${str(q.code_challenge).length} stateLen=${str(q.state).length} callback=${(() => { try { const u = new URL(str(q.redirect_uri)); return u.origin + u.pathname.split('/').slice(0, 2).join('/'); } catch { return 'invalid'; } })()}` });
    });
    next();
  });
  // Firebase Functions already parses the body. These also support standalone test servers.
  app.use(express.json({ limit: '8kb' }));
  app.use(express.urlencoded({ extended: false, limit: '8kb' }));
  // MCP SDK's OAuthClientMetadataSchema requires `redirect_uris` to be an array. Headless RFC 8628 device clients omit it.
  app.post('/register', (req, _res, next) => {
    if (isPlainObject(req.body) && req.body.redirect_uris === undefined
      && Array.isArray(req.body.grant_types) && req.body.grant_types.includes(DEVICE_GRANT_TYPE)) {
      req.body = { ...req.body, redirect_uris: [] };
    }
    next();
  });
  app.get('/oauth/request/:id', async (req, res) => {
    try { res.json(await provider.describeRequest(String(req.params.id), cookie(req))); }
    catch (error) { res.status(400).json({ error: 'invalid_request', message: error instanceof OAuthError ? error.message : 'Start again in your assistant.' }); }
  });
  app.post('/oauth/consent', async (req, res) => {
    if (req.headers.origin !== new URL(provider.issuer).origin) {
      res.status(403).json({ error: 'access_denied', message: 'Open this page from your assistant to connect.' });
      return;
    }
    try {
      const body = req.body;
      if (!isPlainObject(body) || typeof body.request !== 'string' || typeof body.approve !== 'boolean'
        || (body.fullRoutes !== undefined && typeof body.fullRoutes !== 'boolean')) {
        res.status(400).json({ error: 'invalid_request', message: 'Invalid consent request.' }); return;
      }
      let uid: string | undefined;
      if (body.approve) {
        const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
        if (!bearer) { res.status(401).json({ error: 'access_denied', message: 'Sign in with Apple first.' }); return; }
        const identity = await verifyLogin(bearer);
        if (!identity.apple && !identity.reviewer) { res.status(403).json({ error: 'access_denied', message: 'Use Sign in with Apple to connect your KROK account.' }); return; }
        uid = identity.uid;
      }
      const redirect = await provider.finishConsent(body.request, cookie(req), uid, body.approve);
      if (body.approve && onConnected) await onConnected(body.request).catch(() => undefined);
      res.clearCookie(CONSENT_COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
      res.json({ redirect });
    } catch (error) {
      res.status(400).json({ error: 'invalid_request', message: error instanceof OAuthError ? error.message : 'Your login expired. Sign in again and retry.' });
    }
  });
  app.post('/oauth/device_authorization', async (req, res) => {
    try {
      if (!await limiter.hit(`devauth_${ipKey(req)}`, 10, 60_000)) {
        res.setHeader('Retry-After', '60');
        res.status(429).json({ error: 'temporarily_unavailable', error_description: 'Too many requests. Try again in a minute.' }); return;
      }
      const body = req.body;
      if (!isPlainObject(body) || typeof body.client_id !== 'string'
        || (body.scope !== undefined && typeof body.scope !== 'string')) {
        res.status(400).json({ error: 'invalid_request', error_description: 'Invalid device authorization request.' }); return;
      }
      const resourceUrl = parseOptionalResource(body.resource);
      res.json(await provider.startDeviceAuthorization(body.client_id, body.scope, resourceUrl));
    } catch (error) {
      if (error instanceof OAuthError) {
        res.status(error instanceof InvalidClientError ? 401 : 400).json(error.toResponseObject()); return;
      }
      res.status(400).json({ error: 'invalid_request', error_description: 'Invalid device authorization request.' });
    }
  });
  app.get('/oauth/device/request', async (req, res) => {
    try {
      if (!await limiter.hit(`devreq_${ipKey(req)}`, 15, 60_000)) {
        res.setHeader('Retry-After', '60');
        res.status(429).json({ error: 'temporarily_unavailable', message: 'Too many code lookups. Try again in a minute.' }); return;
      }
      if (typeof req.query.code !== 'string') {
        res.status(400).json({ error: 'invalid_request', message: 'Enter the code shown by your assistant.' }); return;
      }
      const result = await provider.describeDeviceRequest(req.query.code, cookie(req));
      res.cookie(CONSENT_COOKIE, result.csrf, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: result.maxAgeMs });
      res.json(result.info);
    } catch (error) {
      res.status(400).json({ error: 'invalid_request', message: error instanceof OAuthError ? error.message : 'Start again in your assistant.' });
    }
  });
  app.post('/oauth/device/consent', async (req, res) => {
    if (req.headers.origin !== new URL(provider.issuer).origin) {
      res.status(403).json({ error: 'access_denied', message: 'Open this page from your assistant to connect.' });
      return;
    }
    try {
      const body = req.body;
      if (!isPlainObject(body) || typeof body.userCode !== 'string' || typeof body.approve !== 'boolean') {
        res.status(400).json({ error: 'invalid_request', message: 'Invalid consent request.' }); return;
      }
      let uid: string | undefined;
      if (body.approve) {
        const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
        if (!bearer) { res.status(401).json({ error: 'access_denied', message: 'Sign in with Apple first.' }); return; }
        const identity = await verifyLogin(bearer);
        if (!identity.apple && !identity.reviewer) { res.status(403).json({ error: 'access_denied', message: 'Use Sign in with Apple to connect your KROK account.' }); return; }
        uid = identity.uid;
      }
      const result = await provider.finishDeviceConsent(body.userCode, cookie(req), uid, body.approve);
      res.clearCookie(CONSENT_COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
      res.json({ ok: true, approved: result.approved });
    } catch (error) {
      res.status(400).json({ error: 'invalid_request', message: error instanceof OAuthError ? error.message : 'Your login expired. Sign in again and retry.' });
    }
  });
  // Confidential clients (Gemini) authenticate with HTTP Basic or a body secret. The SDK reads only the body and compares
  // a stored plaintext secret, so check the stored hash here; getClient then shows the SDK a public client.
  app.post(['/token', '/revoke'], express.urlencoded({ extended: false, limit: '8kb' }), async (req, res, next) => {
    try {
      const body = isPlainObject(req.body) ? req.body : {};
      let secret = body.client_secret;
      const basic = /^Basic ([A-Za-z0-9+/=]+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
      if (basic) {
        const decoded = Buffer.from(basic, 'base64').toString('utf8'), i = decoded.indexOf(':');
        if (i < 1) throw new InvalidClientError('Invalid client credentials.');
        // RFC 6749 2.3.1: both parts are form-encoded before Base64.
        const id = decodeURIComponent(decoded.slice(0, i).replace(/\+/g, ' ')), pass = decodeURIComponent(decoded.slice(i + 1).replace(/\+/g, ' '));
        if (body.client_id !== undefined && body.client_id !== id) throw new InvalidClientError('Client ID does not match.');
        req.body = { ...body, client_id: id };
        secret = pass;
      }
      await provider.verifyClientSecret((req.body as Record<string, unknown>).client_id, secret);
      next();
    } catch (error) {
      if (error instanceof OAuthError) { res.status(401).json(error.toResponseObject()); return; }
      res.status(400).json({ error: 'invalid_request', error_description: 'Invalid client credentials.' });
    }
  });
  // Intercept RFC 8628 device_code token polling before MCP SDK's tokenHandler rejects unknown grant types.
  app.post('/token', async (req, res, next) => {
    if (!isPlainObject(req.body) || req.body.grant_type !== DEVICE_GRANT_TYPE) { next(); return; }
    try {
      if (typeof req.body.client_id !== 'string' || typeof req.body.device_code !== 'string') {
        res.status(400).json({ error: 'invalid_request', error_description: 'Invalid device token request.' }); return;
      }
      const resourceUrl = parseOptionalResource(req.body.resource);
      const out = await provider.exchangeDeviceCode(req.body.client_id, req.body.device_code, resourceUrl);
      if (out.kind === 'tokens') { res.json(out.tokens); return; }
      if (out.quiet) res.locals.quietOAuthPoll = true;
      res.status(out.status).json({ error: out.error, error_description: out.error_description });
    } catch (error) {
      if (error instanceof OAuthError) {
        res.status(error instanceof InvalidClientError ? 401 : 400).json(error.toResponseObject()); return;
      }
      res.status(400).json({ error: 'invalid_request', error_description: 'Invalid device token request.' });
    }
  });
  // The SDK advertises confidential-client auth methods too. KROK registers only public PKCE clients by default.
  const metadata = {
    ...createOAuthMetadata({ provider, issuerUrl: new URL(provider.issuer), scopesSupported: OAUTH_SCOPES }),
    device_authorization_endpoint: `${provider.issuer}oauth/device_authorization`,
    grant_types_supported: ['authorization_code', 'refresh_token', DEVICE_GRANT_TYPE],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
  };
  app.get('/.well-known/oauth-authorization-server', (_req, res) => res.json(metadata));
  app.get('/.well-known/oauth-protected-resource', (_req, res) => res.json({ resource: provider.resource,
    authorization_servers: [provider.issuer], scopes_supported: OAUTH_SCOPES,
    resource_documentation: `${provider.issuer}setup`, resource_policy_uri: `${provider.issuer}privacy` }));
  app.use(mcpAuthRouter({ provider, issuerUrl: new URL(provider.issuer), resourceServerUrl: new URL(provider.resource),
    serviceDocumentationUrl: new URL(`${provider.issuer}setup`), scopesSupported: OAUTH_SCOPES,
    resourceName: 'KROK Apple Health', clientRegistrationOptions: { clientSecretExpirySeconds: 0 } }));
  app.use((_req, res) => res.status(404).json({ error: 'not_found' }));
  app.use((error: { status?: number }, _req: Request, res: express.Response, _next: express.NextFunction) => {
    const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 503;
    res.status(status).json({ error: status === 503 ? 'temporarily_unavailable' : 'invalid_request' });
  });
  return app;
}
