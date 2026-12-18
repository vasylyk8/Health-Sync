import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { KrokOAuth, DEFAULT_SCOPES, OAUTH_SCOPES, DEVICE_GRANT_TYPE, pkceChallenge } from '../../src/auth/oauth.js';
import { createOAuthRouter } from '../../src/auth/oauth-router.js';
import { generateToken } from '../../src/auth/tokens.js';
import { handleMcp, TOOL_NAMES, toolScopes } from '../../src/mcp/server.js';
import { MemoryOAuthStore } from '../helpers/oauth.js';
import { makeEnv, type Env } from '../helpers/memory.js';

let server: Server, base: string, store: MemoryOAuthStore, oauth: KrokOAuth, env: Env;
let allowed = true;
let nowMs = Date.now();
let router: ReturnType<typeof createOAuthRouter>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/mcp', (req, res) => handleMcp(Object.assign(req, { url: '/mcp' }), res, {
    oauth, meta: env.meta, data: env.data, tokens: { resolve: async () => null },
    limiter: { hit: async () => allowed }, connections: { touch: async () => undefined },
    accessLog: { record: async () => undefined },
  }));
  app.use((req, res, next) => router(req, res, next));
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());
beforeEach(async () => {
  nowMs = Date.now();
  env = makeEnv(nowMs); store = new MemoryOAuthStore(); allowed = true;
  oauth = new KrokOAuth(store, 'https://krok.test', () => nowMs);
  router = createOAuthRouter(oauth, async (token) => {
    if (token === 'bad') throw new Error('invalid token');
    return { uid: env.uid, apple: token === 'apple', reviewer: token === 'reviewer' };
  }, { hit: async () => allowed });
  await store.set(`users/${env.uid}`, await env.meta.getUser(env.uid) ?? { generation: 1, connections: {} });
});
const callback = 'https://claude.ai/api/mcp/auth_callback';
async function post(path: string, body: object, headers: Record<string, string> = {}) {
  return fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'manual' });
}
async function begin(scopes = DEFAULT_SCOPES) {
  const registration = await post('/register', { redirect_uris: [callback], client_name: 'Claude', token_endpoint_auth_method: 'none' });
  expect(registration.status).toBe(201);
  const { client_id } = await registration.json() as { client_id: string };
  const verifier = generateToken();
  const params = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: callback, resource: oauth.resource,
    code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', scope: scopes.join(' '), state: 'state-preserved' });
  const response = await fetch(`${base}/authorize?${params}`, { redirect: 'manual' });
  expect(response.status).toBe(302);
  expect(response.headers.get('set-cookie')).toMatch(/HttpOnly/);
  expect(response.headers.get('set-cookie')).toMatch(/Secure/);
  expect(response.headers.get('set-cookie')).toMatch(/SameSite=Lax/i);
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
  const request = new URL(response.headers.get('location')!).searchParams.get('request')!;
  return { client_id, verifier, cookie, request };
}
async function authorize(login = 'apple', scopes = DEFAULT_SCOPES) {
  const pending = await begin(scopes);
  const response = await post('/oauth/consent', { request: pending.request, approve: true, fullRoutes: false },
    { origin: 'https://krok.test', cookie: pending.cookie, authorization: `Bearer ${login}` });
  return { ...pending, response };
}
async function token(scopes = DEFAULT_SCOPES) {
  const pending = await authorize('apple', scopes);
  expect(pending.response.status).toBe(200);
  const { redirect } = await pending.response.json() as { redirect: string };
  const url = new URL(redirect);
  expect(url.searchParams.get('state')).toBe('state-preserved');
  const response = await post('/token', { grant_type: 'authorization_code', client_id: pending.client_id,
    code: url.searchParams.get('code'), redirect_uri: callback, code_verifier: pending.verifier, resource: oauth.resource });
  expect(response.status).toBe(200);
  return { ...pending, ...await response.json() as { access_token: string; refresh_token: string } };
}

describe('Public OAuth HTTP boundary', () => {
  it('publishes authorization and resource metadata with public PKCE authentication', async () => {
    const metadata = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(metadata).toMatchObject({ issuer: 'https://krok.test/', token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'] });
    const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource).toMatchObject({ resource: oauth.resource, authorization_servers: [oauth.issuer] });
    expect(resource.scopes_supported).toEqual(OAUTH_SCOPES);
  });
  it('uses a Secure HttpOnly Firebase-forwarded session binding', async () => {
    const pending = await begin();
    expect(pending.cookie).toMatch(/^__session=/);
    const response = await fetch(`${base}/oauth/request/${pending.request}`, { headers: { cookie: pending.cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ clientName: 'Claude', callbackHost: 'claude.ai' });
    expect((await fetch(`${base}/oauth/request/${pending.request}`)).status).toBe(400);
  });
  it.each(['https://evil.test', 'null', ''])('rejects consent from an untrusted Origin %s', async (origin) => {
    const pending = await begin();
    const response = await post('/oauth/consent', { request: pending.request, approve: true }, { origin, cookie: pending.cookie, authorization: 'Bearer apple' });
    expect(response.status).toBe(403);
  });
  it.each(['ordinary-password', 'bad', ''])('refuses untrusted or missing login %s', async (login) => {
    const pending = await authorize(login);
    expect(pending.response.status).not.toBe(200);
    expect([...store.docs.keys()].some((key) => key.includes('oauthGrants'))).toBe(false);
  });
  it('allows only the explicit reviewer identity as a password-login exception', async () => {
    expect((await authorize('reviewer')).response.status).toBe(200);
  });
  it('enforces PKCE at the actual SDK token endpoint', async () => {
    const pending = await authorize();
    const { redirect } = await pending.response.json() as { redirect: string };
    const fields = { grant_type: 'authorization_code', client_id: pending.client_id, code: new URL(redirect).searchParams.get('code'), redirect_uri: callback, resource: oauth.resource };
    expect((await post('/token', { ...fields, code_verifier: generateToken() })).status).toBe(400);
    expect((await post('/token', { ...fields, code_verifier: pending.verifier })).status).toBe(200);
    expect((await post('/token', { ...fields, code_verifier: pending.verifier })).status).toBe(400);
  });
  it('rotates and revokes credentials through the HTTP endpoints', async () => {
    const first = await token();
    const refresh = await post('/token', { grant_type: 'refresh_token', client_id: first.client_id, refresh_token: first.refresh_token, resource: oauth.resource });
    expect(refresh.status).toBe(200);
    const next = await refresh.json() as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(first.refresh_token);
    expect((await post('/revoke', { client_id: first.client_id, token: next.refresh_token })).status).toBe(200);
    await expect(oauth.verifyAccessToken(next.access_token)).rejects.toThrow();
  });
  it('returns a refresh token to a client that asks only for data scopes (ChatGPT)', async () => {
    const first = await token(DEFAULT_SCOPES.filter((s) => s !== 'offline_access'));
    expect(first.refresh_token).toBeTruthy();
    const refresh = await post('/token', { grant_type: 'refresh_token', client_id: first.client_id, refresh_token: first.refresh_token, resource: oauth.resource });
    expect(refresh.status).toBe(200);
    expect((await refresh.json() as { refresh_token?: string }).refresh_token).toBeTruthy();
  });
  it('logs rejected token requests without logging credentials', async () => {
    const first = await token();
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    const hsLog = process.env.HS_LOG; delete process.env.HS_LOG;
    process.stdout.write = ((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      const response = await post('/token', { grant_type: 'refresh_token', client_id: first.client_id, refresh_token: generateToken(), scope: 'health:daily:read' });
      expect(response.status).toBe(400);
    } finally { process.stdout.write = write; if (hsLog !== undefined) process.env.HS_LOG = hsLog; }
    const entry = lines.map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return undefined; } })
      .find((e) => e?.message === 'oauth request rejected');
    expect(entry).toMatchObject({ severity: 'WARNING', op: '/token', status: 400, code: 'refresh_token', note: 'resource=false scope=health:daily:read' });
    expect(lines.join('')).not.toContain(first.refresh_token);
  });
  it('accepts a long Google state and an empty scope, and logs a refused authorization without secrets', async () => {
    const gemini = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-x';
    const { client_id } = await (await post('/register', { redirect_uris: [gemini], token_endpoint_auth_method: 'none' })).json() as { client_id: string };
    const challenge = pkceChallenge(generateToken()), state = 'S'.repeat(2500);
    const ok = await fetch(`${base}/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: gemini, code_challenge: challenge, code_challenge_method: 'S256', scope: '', state })}`, { redirect: 'manual' });
    expect(ok.headers.get('location')).toMatch(/^https:\/\/krok\.test\/connect\?request=/);
    const request = new URL(ok.headers.get('location')!).searchParams.get('request')!;
    const cookie = ok.headers.get('set-cookie')!.split(';')[0]!;
    expect((await (await fetch(`${base}/oauth/request/${request}`, { headers: { cookie } })).json() as { scopes: string[] }).scopes).toEqual(DEFAULT_SCOPES);
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    const hsLog = process.env.HS_LOG; delete process.env.HS_LOG;
    process.stdout.write = ((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      const refused = await fetch(`${base}/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: gemini, code_challenge: challenge, code_challenge_method: 'S256', scope: 'openid', state: 'secret-state' })}`, { redirect: 'manual' });
      expect(new URL(refused.headers.get('location')!).searchParams.get('error')).toBe('invalid_scope');
    } finally { process.stdout.write = write; if (hsLog !== undefined) process.env.HS_LOG = hsLog; }
    const entry = lines.map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return undefined; } }).find((e) => e?.message === 'oauth authorize rejected');
    expect(entry).toMatchObject({ severity: 'WARNING', status: 302, code: 'invalid_scope', reason: 'Unknown KROK permission.' });
    expect(String(entry?.note)).toContain('scope=openid');
    expect(String(entry?.note)).toContain('callback=https://oauth-redirect.googleusercontent.com/r');
    expect(lines.join('')).not.toContain('secret-state');
    expect(lines.join('')).not.toContain(challenge);
  });
  it('registers Gemini as a confidential PKCE client and checks its secret by HTTP Basic or body', async () => {
    const gemini = 'https://oauth-redirect.googleusercontent.com/r/krok-project';
    const user = await store.get<Record<string, unknown>>(`users/${env.uid}`);
    await store.set(`users/${env.uid}`, { ...user, analytics: { internal: true } });
    // No token_endpoint_auth_method: RFC 7591 default client_secret_basic.
    const registration = await post('/register', { redirect_uris: [gemini], client_name: 'Gemini' });
    expect(registration.status).toBe(201);
    const client = await registration.json() as { client_id: string; client_secret: string; token_endpoint_auth_method: string };
    expect(client.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(client.client_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(await store.get(`oauthClients/${client.client_id}`))).not.toContain(client.client_secret);
    expect(await oauth.clientsStore.getClient(client.client_id)).not.toHaveProperty('client_secret_hash');
    const verifier = generateToken();
    const params = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: gemini, resource: oauth.resource,
      code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', scope: DEFAULT_SCOPES.join(' '), state: 's' });
    const started = await fetch(`${base}/authorize?${params}`, { redirect: 'manual' });
    const cookie = started.headers.get('set-cookie')!.split(';')[0]!, request = new URL(started.headers.get('location')!).searchParams.get('request')!;
    const consent = await post('/oauth/consent', { request, approve: true }, { origin: 'https://krok.test', cookie, authorization: 'Bearer apple' });
    expect(consent.status).toBe(200);
    const code = new URL((await consent.json() as { redirect: string }).redirect).searchParams.get('code')!;
    const form = (fields: Record<string, string>, auth?: string) => fetch(`${base}/token`, { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(auth ? { authorization: auth } : {}) }, body: new URLSearchParams(fields) });
    const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
    const exchange = { grant_type: 'authorization_code', code, redirect_uri: gemini, code_verifier: verifier, resource: oauth.resource };
    expect((await form(exchange)).status).toBe(400);
    expect((await form({ ...exchange, client_id: client.client_id })).status).toBe(401);
    expect((await form(exchange, basic(client.client_id, generateToken()))).status).toBe(401);
    expect((await form({ ...exchange, client_id: 'someone-else' }, basic(client.client_id, client.client_secret))).status).toBe(401);
    const issued = await form(exchange, basic(client.client_id, client.client_secret));
    expect(issued.status).toBe(200);
    const tokens = await issued.json() as { access_token: string; refresh_token: string };
    expect(tokens.refresh_token).toBeTruthy();
    const refresh = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, resource: oauth.resource, client_id: client.client_id };
    expect((await form(refresh)).status).toBe(401);
    expect((await form({ ...refresh, client_secret: client.client_secret })).status).toBe(200);
  });
  it('accepts the exact public registration Gemini sends (six callbacks, method none) and completes PKCE without a secret', async () => {
    const id = 'user_bound_custom-mcp-5c8eb145022d52f3491c96c2';
    const callbacks = ['oauth-redirect-sandbox', 'oauth-redirect-test', 'oauth-redirect'].flatMap((h) => ['r', 'a'].map((k) => `https://${h}.googleusercontent.com/${k}/${id}`));
    const user = await store.get<Record<string, unknown>>(`users/${env.uid}`);
    await store.set(`users/${env.uid}`, { ...user, analytics: { internal: true } });
    const registration = await post('/register', { redirect_uris: callbacks, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, { 'user-agent': 'OpenAuth' });
    expect(registration.status).toBe(201);
    const client = await registration.json() as { client_id: string; client_secret?: string; token_endpoint_auth_method: string };
    expect(client.token_endpoint_auth_method).toBe('none');
    expect(client.client_secret).toBeUndefined();
    const redirect = callbacks[4]!, verifier = generateToken();
    // Gemini may omit `resource`; a wrong one is still refused.
    const params = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: redirect,
      code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', scope: DEFAULT_SCOPES.join(' '), state: 's' });
    const wrong = await fetch(`${base}/authorize?${params}&resource=${encodeURIComponent('https://evil.test/mcp')}`, { redirect: 'manual' });
    expect(new URL(wrong.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const started = await fetch(`${base}/authorize?${params}`, { redirect: 'manual' });
    expect(started.headers.get('location')).toMatch(/^https:\/\/krok\.test\/connect\?request=/);
    const cookie = started.headers.get('set-cookie')!.split(';')[0]!, request = new URL(started.headers.get('location')!).searchParams.get('request')!;
    const consent = await post('/oauth/consent', { request, approve: true }, { origin: 'https://krok.test', cookie, authorization: 'Bearer apple' });
    expect(consent.status).toBe(200);
    const back = new URL((await consent.json() as { redirect: string }).redirect);
    expect(back.origin + back.pathname).toBe(redirect);
    const issued = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client.client_id, code: back.searchParams.get('code')!, redirect_uri: redirect, code_verifier: verifier }) });
    expect(issued.status).toBe(200);
    const { refresh_token } = await issued.json() as { refresh_token: string };
    const refreshed = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token }) });
    expect(refreshed.status).toBe(200);
    expect((await post('/register', { redirect_uris: [...callbacks, ...callbacks], token_endpoint_auth_method: 'none' })).status).toBe(400);
  });
  it('still requires Claude to send the resource parameter', async () => {
    const registration = await post('/register', { redirect_uris: [callback], client_name: 'Claude', token_endpoint_auth_method: 'none' });
    const { client_id } = await registration.json() as { client_id: string };
    const params = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: callback, code_challenge: pkceChallenge(generateToken()), code_challenge_method: 'S256' });
    const refused = await fetch(`${base}/authorize?${params}`, { redirect: 'manual' });
    expect(new URL(refused.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
  });
  it('keeps Claude and ChatGPT callbacks public-only', async () => {
    for (const method of ['client_secret_post', 'client_secret_basic', undefined]) {
      const response = await post('/register', { redirect_uris: [callback], client_name: 'Claude', ...(method ? { token_endpoint_auth_method: method } : {}) });
      expect(response.status).toBe(400);
    }
  });
  it('rate limits public authorization and MCP traffic', async () => {
    const credentials = await token(); allowed = false;
    expect((await fetch(`${base}/.well-known/oauth-authorization-server`)).status).toBe(429);
    expect((await post('/mcp', {}, { authorization: `Bearer ${credentials.access_token}` })).status).toBe(429);
  });
  it('provides an authentication discovery challenge, not a secret URL', async () => {
    const response = await post('/mcp', {});
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(`${oauth.issuer}.well-known/oauth-protected-resource/mcp`);
  });
  it('lists all tools without duplicate profile names and returns the account identity', async () => {
    const credentials = await token();
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${credentials.access_token}` } } }));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES, 'get_account'].sort());
      expect(tools.every((tool) => tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint === false)).toBe(true);
      const result = await client.callTool({ name: 'get_account', arguments: {} });
      expect(result.structuredContent).toMatchObject({ nickname: 'KROK account' });
      expect(result.structuredContent?.id).not.toBe(env.uid);
      const profile = await client.callTool({ name: 'get_profile', arguments: {} });
      expect(profile.isError).toBe(true);
      expect(profile._meta).toHaveProperty('mcp/www_authenticate');
      const events = await client.callTool({ name: 'get_health_events', arguments: { start_date: '2026-10-01', end_date: '2026-10-02' } });
      expect(events.isError).toBe(true);
    } finally { await client.close(); }
  });
  it('does not expose or execute removed tools even with all OAuth permissions', async () => {
    const credentials = await token(OAUTH_SCOPES);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${credentials.access_token}` } } }));
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(21);
      expect(client.getInstructions()).not.toMatch(/get_glucose|get_health_events/);
      for (const name of ['get_glucose', 'get_health_events']) {
        expect(tools.some((tool) => tool.name === name)).toBe(false);
        const result = await client.callTool({ name, arguments: { start_date: '2024-01-01', end_date: '2024-01-07' } });
        expect(result.isError).toBe(true);
        expect(result.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.stringContaining('not found') })]));
      }
    } finally { await client.close(); }
  });
  it('lets an ordinary connection ask for the exact route without a separate permission', async () => {
    const credentials = await token();
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${credentials.access_token}` } } }));
    try {
      const result = await client.callTool({ name: 'get_workout_route', arguments: { workout_id: 'missing-workout-0001', include_full_route: true } });
      // The tool runs (and reports the unknown workout) instead of refusing for lack of permission.
      expect(result._meta ?? {}).not.toHaveProperty('mcp/www_authenticate');
      expect(JSON.stringify(result.content)).not.toMatch(/does not have permission/);
    } finally { await client.close(); }
  });
  it('separates sensitive event and profile permission from workout-only grants', () => {
    expect(TOOL_NAMES.every((name) => toolScopes(name).length > 0)).toBe(true);
    expect(() => toolScopes('undeclared_future_tool')).toThrow(/Declare OAuth permissions/);
    expect(toolScopes('get_profile')).toEqual(['health:profile:read']);
    expect(() => toolScopes('get_health_events')).toThrow(/Declare OAuth permissions/);
    expect(() => toolScopes('get_glucose')).toThrow(/Declare OAuth permissions/);
    expect(toolScopes('get_nutrition_log')).toContain('health:events:read');
    expect(DEFAULT_SCOPES).not.toContain('health:events:read');
    expect(DEFAULT_SCOPES).not.toContain('health:profile:read');
  });
  it('supports Antigravity local callback as public-only with optional resource', async () => {
    const localUri = 'https://antigravity.google/oauth-callback';
    for (const method of ['client_secret_post', 'client_secret_basic', undefined]) {
      const rejected = await post('/register', { redirect_uris: [localUri], client_name: 'Antigravity', ...(method ? { token_endpoint_auth_method: method } : {}) });
      expect(rejected.status).toBe(400);
    }
    const reg = await post('/register', { redirect_uris: [localUri], client_name: 'Google Antigravity', token_endpoint_auth_method: 'none' });
    expect(reg.status).toBe(201);
    const { client_id } = await reg.json() as { client_id: string };

    const okParams = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: localUri, code_challenge: pkceChallenge(generateToken()), code_challenge_method: 'S256' });
    const okRes = await fetch(`${base}/authorize?${okParams}`, { redirect: 'manual' });
    expect(okRes.status).toBe(302);
    expect(okRes.headers.get('location')).toContain('/connect?request=');

    const badParams = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: localUri, resource: 'https://evil.example/mcp', code_challenge: pkceChallenge(generateToken()), code_challenge_method: 'S256' });
    const badRes = await fetch(`${base}/authorize?${badParams}`, { redirect: 'manual' });
    expect(badRes.status).toBe(302);
    expect(new URL(badRes.headers.get('location')!).searchParams.get('error')).toBeTruthy();
  });
  it('allows public PKCE and confidential client auth for Antigravity Remote Agents callback', async () => {
    const remoteUri = 'https://antigravity.google.com/oauth/callback';
    const pub = await post('/register', { redirect_uris: [remoteUri], client_name: 'Antigravity Remote', token_endpoint_auth_method: 'none' });
    expect(pub.status).toBe(201);
    expect((await pub.json() as { client_secret?: string }).client_secret).toBeUndefined();

    for (const method of ['client_secret_basic', 'client_secret_post', undefined] as const) {
      const reg = await post('/register', { redirect_uris: [remoteUri], client_name: 'Antigravity Remote', ...(method ? { token_endpoint_auth_method: method } : {}) });
      expect(reg.status).toBe(201);
      const body = await reg.json() as { client_id: string; client_secret?: string; token_endpoint_auth_method: string };
      expect(body.client_secret).toBeTruthy();
      expect(body.token_endpoint_auth_method).toBe(method ?? 'client_secret_basic');

      const wrong = await fetch(`${base}/token`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...(body.token_endpoint_auth_method === 'client_secret_basic'
            ? { authorization: `Basic ${Buffer.from(`${body.client_id}:wrong-secret`).toString('base64')}` }
            : {}),
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: 'not-a-real-code',
          redirect_uri: remoteUri,
          code_verifier: generateToken(),
          ...(body.token_endpoint_auth_method === 'client_secret_post'
            ? { client_id: body.client_id, client_secret: 'wrong-secret' }
            : {}),
        }),
      });
      expect(wrong.status).toBe(401);
      expect((await wrong.json() as { error: string }).error).toBe('invalid_client');
    }
  });
  it('supports Muse public PKCE registration, optional resource, and reviewer callback exchange', async () => {
    const callbacks = [
      'https://platform.muse.ai/oauth/credential-test/callback',
      'https://muse.ai/api/hatch/oauth/callback',
    ];
    for (const method of ['client_secret_post', 'client_secret_basic', undefined]) {
      const rejected = await post('/register', { redirect_uris: [callbacks[0]!], client_name: 'Muse', ...(method ? { token_endpoint_auth_method: method } : {}) });
      expect(rejected.status).toBe(400);
    }

    const reg = await post('/register', {
      redirect_uris: callbacks,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: 'health:daily:read health:routes:read health:workouts:read offline_access',
      client_name: 'Muse',
    });
    expect(reg.status).toBe(201);
    const { client_id } = await reg.json() as { client_id: string };

    const verifier = generateToken();
    const okParams = new URLSearchParams({
      response_type: 'code',
      client_id,
      redirect_uri: callbacks[0]!,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
      scope: 'health:daily:read health:routes:read health:workouts:read offline_access',
      state: 'muse-state',
    });
    const started = await fetch(`${base}/authorize?${okParams}`, { redirect: 'manual' });
    expect(started.status).toBe(302);
    const cookie = started.headers.get('set-cookie')!.split(';')[0]!;
    const request = new URL(started.headers.get('location')!).searchParams.get('request')!;

    const wrong = await fetch(`${base}/authorize?${okParams}&resource=${encodeURIComponent('https://evil.example/mcp')}`, { redirect: 'manual' });
    expect(new URL(wrong.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');

    const consent = await post('/oauth/consent', { request, approve: true }, { origin: 'https://krok.test', cookie, authorization: 'Bearer reviewer' });
    expect(consent.status).toBe(200);
    const back = new URL((await consent.json() as { redirect: string }).redirect);
    expect(back.origin + back.pathname).toBe(callbacks[0]);

    const issued = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id,
        code: back.searchParams.get('code')!,
        redirect_uri: callbacks[0]!,
        code_verifier: verifier,
      }),
    });
    expect(issued.status).toBe(200);
    const { refresh_token, expires_in } = await issued.json() as { refresh_token: string; expires_in: number };
    expect(refresh_token).toBeTruthy();
    expect(expires_in).toBe(7200);

    const refreshed = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id, refresh_token }),
    });
    expect(refreshed.status).toBe(200);
    expect((await refreshed.json() as { expires_in: number }).expires_in).toBe(7200);
  });
  it('allows public and confidential PKCE with optional resource for Perplexity callbacks', async () => {
    const callbacks = [
      'https://www.perplexity.ai/rest/connections/oauth_callback',
      'https://enterprise.perplexity.ai/rest/connections/oauth_callback',
    ];
    const pub = await post('/register', { redirect_uris: [callbacks[0]!], client_name: 'Perplexity', token_endpoint_auth_method: 'none' });
    expect(pub.status).toBe(201);
    const { client_id: pubId } = await pub.json() as { client_id: string };
    const verifier = generateToken();
    const okParams = new URLSearchParams({
      response_type: 'code',
      client_id: pubId,
      redirect_uri: callbacks[0]!,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
      state: 'pplx-http',
    });
    const wrong = await fetch(`${base}/authorize?${okParams}&resource=${encodeURIComponent('https://evil.example/mcp')}`, { redirect: 'manual' });
    expect(new URL(wrong.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const started = await fetch(`${base}/authorize?${okParams}`, { redirect: 'manual' });
    expect(started.status).toBe(302);

    const conf = await post('/register', { redirect_uris: [callbacks[1]!], client_name: 'Perplexity Enterprise' });
    expect(conf.status).toBe(201);
    const confClient = await conf.json() as { client_id: string; client_secret: string; token_endpoint_auth_method: string };
    expect(confClient.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(confClient.client_secret).toBeTruthy();

    const wrongSecret = await fetch(`${base}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${confClient.client_id}:wrong-secret`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: 'bad', redirect_uri: callbacks[1]!, code_verifier: generateToken() }),
    });
    expect(wrongSecret.status).toBe(401);
    expect((await wrongSecret.json() as { error: string }).error).toBe('invalid_client');
  });

  it('allows public and confidential PKCE with optional resource for Grok and Grok Bot callbacks', async () => {
    const callbacks = [
      'https://grok.com/connectors-oauth-exchange-code/',
      'https://grok.com/connectors-oauth-exchange-code',
      'https://www.cursor.com/bot/mcp/oauth/callback',
    ];
    const rejectedScheme = await post('/register', { redirect_uris: ['cursor://bot/mcp/oauth/callback'], client_name: 'Bad Grok', token_endpoint_auth_method: 'none' });
    expect(rejectedScheme.status).toBe(400);

    const pub = await post('/register', { redirect_uris: [callbacks[0]!, callbacks[1]!], client_name: 'Grok', token_endpoint_auth_method: 'none' });
    expect(pub.status).toBe(201);
    const { client_id: pubId } = await pub.json() as { client_id: string };
    const verifier = generateToken();
    const okParams = new URLSearchParams({
      response_type: 'code',
      client_id: pubId,
      redirect_uri: callbacks[1]!,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
      state: 'grok-http',
    });
    const wrong = await fetch(`${base}/authorize?${okParams}&resource=${encodeURIComponent('https://evil.example/mcp')}`, { redirect: 'manual' });
    expect(new URL(wrong.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const started = await fetch(`${base}/authorize?${okParams}`, { redirect: 'manual' });
    expect(started.status).toBe(302);

    const conf = await post('/register', { redirect_uris: [callbacks[2]!], client_name: 'Grok Bot', token_endpoint_auth_method: 'client_secret_post' });
    expect(conf.status).toBe(201);
    const confClient = await conf.json() as { client_id: string; client_secret: string; token_endpoint_auth_method: string };
    expect(confClient.token_endpoint_auth_method).toBe('client_secret_post');
    expect(confClient.client_secret).toBeTruthy();

    const wrongSecret = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: confClient.client_id,
        client_secret: 'wrong-secret',
        code: 'bad',
        redirect_uri: callbacks[2]!,
        code_verifier: generateToken(),
      }),
    });
    expect(wrongSecret.status).toBe(401);
    expect((await wrongSecret.json() as { error: string }).error).toBe('invalid_client');
  });

  it('allows public and confidential PKCE with optional resource for Manus callback', async () => {
    const callback = 'https://manus.im/api/webhook/mcp/callback';
    const pub = await post('/register', { redirect_uris: [callback], client_name: 'Manus', token_endpoint_auth_method: 'none' });
    expect(pub.status).toBe(201);
    const { client_id: pubId } = await pub.json() as { client_id: string };
    const verifier = generateToken();
    const okParams = new URLSearchParams({
      response_type: 'code',
      client_id: pubId,
      redirect_uri: callback,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
      state: 'manus-http',
    });
    const wrong = await fetch(`${base}/authorize?${okParams}&resource=${encodeURIComponent('https://evil.example/mcp')}`, { redirect: 'manual' });
    expect(new URL(wrong.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const started = await fetch(`${base}/authorize?${okParams}`, { redirect: 'manual' });
    expect(started.status).toBe(302);

    const conf = await post('/register', { redirect_uris: [callback], client_name: 'Manus' });
    expect(conf.status).toBe(201);
    const confClient = await conf.json() as { client_id: string; client_secret: string; token_endpoint_auth_method: string };
    expect(confClient.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(confClient.client_secret).toBeTruthy();

    const wrongSecret = await fetch(`${base}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${confClient.client_id}:wrong-secret`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: 'bad', redirect_uri: callback, code_verifier: generateToken() }),
    });
    expect(wrongSecret.status).toBe(401);
    expect((await wrongSecret.json() as { error: string }).error).toBe('invalid_client');
  });

  it('requires public PKCE for Notion Custom Agents and accepts extra /authorize query params', async () => {
    const callback = 'https://app.notion.com/workflows/mcp/oauth/callback';
    const conf = await post('/register', { redirect_uris: [callback], client_name: 'Notion' });
    expect(conf.status).toBe(400);

    const pub = await post('/register', { redirect_uris: [callback], client_name: 'Notion', token_endpoint_auth_method: 'none' });
    expect(pub.status).toBe(201);
    const { client_id } = await pub.json() as { client_id: string };

    const verifier = generateToken();
    const okParams = new URLSearchParams({
      response_type: 'code',
      client_id,
      redirect_uri: callback,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
      state: 'notion-http',
      nonce: 'notion-nonce-1',
      prompt: 'consent',
      notion_user_id: 'notion-user-123',
    });

    const wrong = await fetch(`${base}/authorize?${okParams}&resource=${encodeURIComponent('https://evil.example/mcp')}`, { redirect: 'manual' });
    expect(new URL(wrong.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');

    const started = await fetch(`${base}/authorize?${okParams}`, { redirect: 'manual' });
    expect(started.status).toBe(302);
    const cookie = started.headers.get('set-cookie')!.split(';')[0]!;
    const requestId = new URL(started.headers.get('location')!).searchParams.get('request')!;

    const consent = await post('/oauth/consent', { request: requestId, approve: true, fullRoutes: false },
      { origin: 'https://krok.test', cookie, authorization: 'Bearer apple' });
    expect(consent.status).toBe(200);
    const { redirect } = await consent.json() as { redirect: string };
    const code = new URL(redirect).searchParams.get('code')!;
    expect(new URL(redirect).searchParams.get('state')).toBe('notion-http');

    const exchanged = await post('/token', {
      grant_type: 'authorization_code',
      client_id,
      code,
      redirect_uri: callback,
      code_verifier: verifier,
    });
    expect(exchanged.status).toBe(200);
    const { access_token, refresh_token } = await exchanged.json() as { access_token: string; refresh_token: string };
    expect(access_token).toBeTruthy();
    expect(refresh_token).toBeTruthy();

    const refreshed = await post('/token', { grant_type: 'refresh_token', client_id, refresh_token });
    expect(refreshed.status).toBe(200);
  });

  it('advertises device_authorization_endpoint and completes RFC 8628 HTTP flow including rate limits and denial', async () => {
    const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json() as {
      device_authorization_endpoint?: string; grant_types_supported?: string[];
    };
    expect(meta.device_authorization_endpoint).toBe('https://krok.test/oauth/device_authorization');
    expect(meta.grant_types_supported).toContain(DEVICE_GRANT_TYPE);

    const reg = await post('/register', {
      grant_types: [DEVICE_GRANT_TYPE, 'refresh_token'], token_endpoint_auth_method: 'none', client_name: 'OpenClaw',
    });
    expect(reg.status).toBe(201);
    const { client_id, redirect_uris } = await reg.json() as { client_id: string; redirect_uris: string[] };
    expect(redirect_uris).toEqual([]);

    const startRes = await fetch(`${base}/oauth/device_authorization`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id, scope: DEFAULT_SCOPES.join(' ') }),
    });
    expect(startRes.status).toBe(200);
    const started = await startRes.json() as { device_code: string; user_code: string };

    // Empty resource string or repeated keys return 400 (never 503).
    const emptyResource = await post('/oauth/device_authorization', { client_id, resource: '' });
    expect(emptyResource.status).toBe(400);
    const duplicateParam = await fetch(`${base}/oauth/device_authorization`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `client_id=${encodeURIComponent(client_id)}&resource=https://a.test&resource=https://b.test`,
    });
    expect(duplicateParam.status).toBe(400);

    const lookup = await fetch(`${base}/oauth/device/request?code=${encodeURIComponent(started.user_code)}`);
    expect(lookup.status).toBe(200);
    const cookie = lookup.headers.get('set-cookie')!.split(';')[0]!;
    expect(await lookup.json()).toMatchObject({ provider: 'openclaw', isLocalClient: true, isDeviceFlow: true });

    const pendingToken = await fetch(`${base}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: DEVICE_GRANT_TYPE, client_id, device_code: started.device_code }),
    });
    expect(pendingToken.status).toBe(400);
    expect((await pendingToken.json() as { error: string }).error).toBe('authorization_pending');

    const slowToken = await fetch(`${base}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: DEVICE_GRANT_TYPE, client_id, device_code: started.device_code }),
    });
    expect(slowToken.status).toBe(400);
    expect((await slowToken.json() as { error: string }).error).toBe('slow_down');

    const consented = await post('/oauth/device/consent', { userCode: started.user_code, approve: true },
      { origin: 'https://krok.test', cookie, authorization: 'Bearer apple' });
    expect(consented.status).toBe(200);
    expect(await consented.json()).toEqual({ ok: true, approved: true });

    nowMs += 15_000;
    const issued = await fetch(`${base}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: DEVICE_GRANT_TYPE, client_id, device_code: started.device_code }),
    });
    expect(issued.status).toBe(200);
    const tokens = await issued.json() as { access_token: string; refresh_token: string };
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();

    const replay = await fetch(`${base}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: DEVICE_GRANT_TYPE, client_id, device_code: started.device_code }),
    });
    expect(replay.status).toBe(400);
    expect((await replay.json() as { error: string }).error).toBe('invalid_grant');

    const deniedStart = await (await post('/oauth/device_authorization', { client_id })).json() as { device_code: string; user_code: string };
    const deniedLookup = await fetch(`${base}/oauth/device/request?code=${encodeURIComponent(deniedStart.user_code)}`);
    const deniedCookie = deniedLookup.headers.get('set-cookie')!.split(';')[0]!;
    const deniedConsent = await post('/oauth/device/consent', { userCode: deniedStart.user_code, approve: false },
      { origin: 'https://krok.test', cookie: deniedCookie });
    expect(deniedConsent.status).toBe(200);
    expect(await deniedConsent.json()).toEqual({ ok: true, approved: false });
    const deniedPoll = await fetch(`${base}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: DEVICE_GRANT_TYPE, client_id, device_code: deniedStart.device_code }),
    });
    expect(deniedPoll.status).toBe(400);
    expect((await deniedPoll.json() as { error: string }).error).toBe('access_denied');

    allowed = false;
    const rateLimited = await fetch(`${base}/oauth/device/request?code=${encodeURIComponent(started.user_code)}`);
    expect(rateLimited.status).toBe(429);
    expect((await rateLimited.json() as { message?: string }).message).toBeTruthy();
  });

  it('supports Cursor Cloud Agents confidential PKCE registration and token exchange', async () => {
    const callback = 'https://www.cursor.com/agents/mcp/oauth/callback';
    const reg = await post('/register', { redirect_uris: [callback], client_name: 'Cursor', token_endpoint_auth_method: 'client_secret_basic' });
    expect(reg.status).toBe(201);
    const { client_id, client_secret } = await reg.json() as { client_id: string; client_secret: string };
    expect(client_secret).toBeTruthy();

    const verifier = generateToken();
    const authRes = await fetch(`${base}/authorize?${new URLSearchParams({
      response_type: 'code', client_id, redirect_uri: callback,
      code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', state: 'cursor-http',
    })}`, { redirect: 'manual' });
    expect(authRes.status).toBe(302);
    const cookie = authRes.headers.get('set-cookie')!.split(';')[0]!;
    const requestId = new URL(authRes.headers.get('location')!).searchParams.get('request')!;

    const consent = await post('/oauth/consent', { request: requestId, approve: true, fullRoutes: false },
      { origin: 'https://krok.test', cookie, authorization: 'Bearer apple' });
    expect(consent.status).toBe(200);
    const code = new URL((await consent.json() as { redirect: string }).redirect).searchParams.get('code')!;

    const badSecret = await fetch(`${base}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(client_id)}:${encodeURIComponent(generateToken())}`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: verifier }),
    });
    expect(badSecret.status).toBe(401);
    expect((await badSecret.json() as { error: string }).error).toBe('invalid_client');

    const okToken = await fetch(`${base}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(client_id)}:${encodeURIComponent(client_secret)}`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: verifier }),
    });
    expect(okToken.status).toBe(200);
    const tokens = await okToken.json() as { access_token: string; refresh_token: string };
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();
  });
});
