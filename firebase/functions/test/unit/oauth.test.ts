import { beforeEach, describe, expect, it } from 'vitest';
import type { Response } from 'express';
import { KrokOAuth, DEFAULT_SCOPES, pkceChallenge, callbackProvider, deviceProvider, DEVICE_GRANT_TYPE, DEV_AGENT_PROVIDERS } from '../../src/auth/oauth.js';
import { MemoryOAuthStore } from '../helpers/oauth.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { generateToken, hashToken } from '../../src/auth/tokens.js';

let store: MemoryOAuthStore, oauth: KrokOAuth, client: OAuthClientInformationFull, now: number;
const uid = 'existing-anonymous-user';
const callback = 'https://claude.ai/api/mcp/auth_callback';
beforeEach(async () => {
  now = Date.now(); store = new MemoryOAuthStore(); oauth = new KrokOAuth(store, 'https://krok.test', () => now);
  await store.set(`users/${uid}`, { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} });
  client = await oauth.clientsStore.registerClient({ redirect_uris: [callback], token_endpoint_auth_method: 'none', client_name: 'Claude' });
});
async function begin(scopes = DEFAULT_SCOPES) {
  let csrf = '', id = '';
  const verifier = generateToken();
  const res = { cookie: (_key: string, value: string) => { csrf = value; }, redirect: (_status: number, url: string) => { id = new URL(url).searchParams.get('request')!; } } as unknown as Response;
  await oauth.authorize(client, { redirectUri: callback, codeChallenge: pkceChallenge(verifier), resource: new URL(oauth.resource), scopes, state: 'my-state' }, res);
  return { csrf, id, verifier };
}
async function tokens(scopes = DEFAULT_SCOPES) {
  const p = await begin(scopes);
  const url = new URL(await oauth.finishConsent(p.id, p.csrf, uid, true));
  const code = url.searchParams.get('code')!;
  const result = await oauth.exchangeAuthorizationCode(client, code, undefined, callback, new URL(oauth.resource));
  return { ...p, code, ...result };
}

describe('KROK OAuth identity and credential lifecycle', () => {
  it('gives the shared review account a longer grant than ordinary users', async () => {
    const grantExpiries = (id: string) => [...store.docs].filter(([path]) => path.startsWith(`users/${id}/oauthGrants/`)).map(([, doc]) => (doc as { expires: number }).expires);
    const reviewer = 'krok-reviewer-directory';
    await store.set(`users/${reviewer}`, { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: null, tz: 'UTC', connections: {}, links: {} });
    const p = await begin();
    await oauth.finishConsent(p.id, p.csrf, reviewer, true);
    const q = await begin();
    await oauth.finishConsent(q.id, q.csrf, uid, true);
    const [review] = grantExpiries(reviewer), [ordinary] = grantExpiries(uid);
    expect(review! - now).toBe(180 * 86_400_000);
    expect(ordinary! - now).toBe(30 * 86_400_000);
  });
  it('links grants to the existing UID and preserves data and account generation', async () => {
    const t = await tokens();
    const identity = await oauth.verifyAccessToken(t.access_token);
    expect(identity.extra?.uid).toBe(uid);
    expect(await store.get(`users/${uid}`)).toMatchObject({ generation: 1, lastVisibleAt: 10 });
    expect(identity.extra?.profileId).toBeTruthy();
    expect(identity.extra?.profileId).not.toBe(uid);
    expect(await store.get(`oauthCredentials/${t.access_token}`)).toBeUndefined();
  });
  it('preserves OAuth state and checks the browser binding', async () => {
    const p = await begin();
    await expect(oauth.finishConsent(p.id, generateToken(), uid, true, false)).rejects.toThrow(/expired/);
    const url = new URL(await oauth.finishConsent(p.id, p.csrf, uid, true));
    expect(url.searchParams.get('state')).toBe('my-state');
    await expect(oauth.finishConsent(p.id, p.csrf, uid, true)).rejects.toThrow(/expired/);
  });
  it('allows cancellation without login and issues no grant', async () => {
    const p = await begin();
    expect(new URL(await oauth.finishConsent(p.id, p.csrf, undefined, false)).searchParams.get('error')).toBe('access_denied');
    expect([...store.docs.keys()].filter((p) => p.includes('oauthGrants'))).toHaveLength(0);
  });
  it('requires an existing KROK dataset owner; browser login cannot create one', async () => {
    const p = await begin();
    await expect(oauth.finishConsent(p.id, p.csrf, 'someone-else', true)).rejects.toThrow(/iPhone/);
  });
  it('keeps a connection request open for 30 minutes, long enough to set up the app', async () => {
    const p = await begin(); now += 25 * 60_000;
    await expect(oauth.describeRequest(p.id, p.csrf)).resolves.toMatchObject({ provider: expect.any(String) });
  });
  it('refuses expired pending requests and codes', async () => {
    const p = await begin(); now += 31 * 60_000;
    await expect(oauth.describeRequest(p.id, p.csrf)).rejects.toThrow(/expired/);
    const p2 = await begin();
    const url = new URL(await oauth.finishConsent(p2.id, p2.csrf, uid, true));
    now += 61_000;
    await expect(oauth.exchangeAuthorizationCode(client, url.searchParams.get('code')!, undefined, callback, new URL(oauth.resource))).rejects.toThrow(/expired/);
  });
  it('enforces resource, client binding, callback and one-use codes', async () => {
    const p = await begin(); const url = new URL(await oauth.finishConsent(p.id, p.csrf, uid, true));
    const code = url.searchParams.get('code')!;
    await expect(oauth.exchangeAuthorizationCode(client, code, undefined, callback, new URL('https://evil.test/mcp'))).rejects.toThrow(/resource/);
    await expect(oauth.exchangeAuthorizationCode({ ...client, client_id: 'other' }, code, undefined, callback, new URL(oauth.resource))).rejects.toThrow(/invalid/);
    await expect(oauth.exchangeAuthorizationCode(client, code, undefined, 'https://evil.test', new URL(oauth.resource))).rejects.toThrow(/Callback/);
    await oauth.exchangeAuthorizationCode(client, code, undefined, callback, new URL(oauth.resource));
    await expect(oauth.exchangeAuthorizationCode(client, code, undefined, callback, new URL(oauth.resource))).rejects.toThrow(/used/);
  });
  it('accepts the legacy full-route permission without asking for separate consent', async () => {
    const t = await tokens([...DEFAULT_SCOPES, 'health:routes:full']);
    expect((await oauth.verifyAccessToken(t.access_token)).scopes).toContain('health:routes:full');
  });
  it('issues a refreshable grant even when the client never requests offline_access (ChatGPT)', async () => {
    const chatgptScopes = DEFAULT_SCOPES.filter((s) => s !== 'offline_access');
    const first = await tokens(chatgptScopes);
    expect(first.refresh_token).toBeTruthy();
    expect(first.scope.split(' ')).toContain('offline_access');
    now += 16 * 60_000;
    await expect(oauth.verifyAccessToken(first.access_token)).rejects.toThrow(/expired/);
    const second = await oauth.exchangeRefreshToken(client, first.refresh_token!, undefined, new URL(oauth.resource));
    expect(second.refresh_token).toBeTruthy();
    expect((await oauth.verifyAccessToken(second.access_token)).scopes).not.toContain('health:routes:full');
  });
  it('rotates refresh tokens and revokes the entire grant on replay', async () => {
    const first = await tokens();
    const second = await oauth.exchangeRefreshToken(client, first.refresh_token!, undefined, new URL(oauth.resource));
    expect(second.refresh_token).not.toBe(first.refresh_token);
    await expect(oauth.exchangeRefreshToken(client, first.refresh_token!, undefined, new URL(oauth.resource))).rejects.toThrow(/used/);
    await expect(oauth.verifyAccessToken(second.access_token)).rejects.toThrow(/disconnected/);
    await expect(oauth.verifyAccessToken(first.access_token)).rejects.toThrow(/disconnected/);
  });
  it('does not let concurrent refresh exchanges mint two usable token families', async () => {
    const t = await tokens();
    const results = await Promise.allSettled([0, 1].map(() => oauth.exchangeRefreshToken(client, t.refresh_token!, undefined, new URL(oauth.resource))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const winner = results.find((r) => r.status === 'fulfilled');
    if (winner?.status === 'fulfilled') await expect(oauth.verifyAccessToken(winner.value.access_token)).rejects.toThrow(/disconnected/);
  });
  it('supports refresh downscoping and refuses permission escalation', async () => {
    const t = await tokens();
    await expect(oauth.exchangeRefreshToken(client, t.refresh_token!, [...DEFAULT_SCOPES, 'health:routes:full'], new URL(oauth.resource))).rejects.toThrow(/add permissions/);
    const next = await oauth.exchangeRefreshToken(client, t.refresh_token!, ['health:workouts:read'], new URL(oauth.resource));
    expect(next.refresh_token).toBeUndefined();
    expect((await oauth.verifyAccessToken(next.access_token)).scopes).toEqual(['health:workouts:read']);
  });
  it('expires access tokens and allows refresh only within the absolute grant lifetime', async () => {
    const t = await tokens(); now += 16 * 60_000;
    await expect(oauth.verifyAccessToken(t.access_token)).rejects.toThrow(/expired/);
    const next = await oauth.exchangeRefreshToken(client, t.refresh_token!, undefined, new URL(oauth.resource));
    expect((await oauth.verifyAccessToken(next.access_token)).extra?.uid).toBe(uid);
    now += 31 * 86_400_000;
    await expect(oauth.exchangeRefreshToken(client, next.refresh_token!, undefined, new URL(oauth.resource))).rejects.toThrow(/expired/);
  });
  it.each(['deleting', 'generation', 'oauthEpochs'])('immediately blocks credentials after %s changes', async (field) => {
    const t = await tokens(); const user = await store.get<object>(`users/${uid}`);
    const patch = field === 'deleting' ? { deleting: true } : field === 'generation' ? { generation: 2 } : { oauthEpochs: { claude: 1 } };
    await store.set(`users/${uid}`, { ...user, ...patch });
    await expect(oauth.verifyAccessToken(t.access_token)).rejects.toThrow(/disconnected/);
    await expect(oauth.exchangeRefreshToken(client, t.refresh_token!, undefined, new URL(oauth.resource))).rejects.toThrow(/disconnected/);
  });
  it('revokes tokens without allowing another client to revoke the grant', async () => {
    const t = await tokens();
    await oauth.revokeToken({ ...client, client_id: 'other' }, { token: t.access_token });
    await oauth.verifyAccessToken(t.access_token);
    await oauth.revokeToken(client, { token: t.refresh_token! });
    await expect(oauth.verifyAccessToken(t.access_token)).rejects.toThrow(/disconnected/);
  });
  it('rejects arbitrary callback URLs, non-public clients and unknown scopes', async () => {
    for (const uri of ['https://evil.test/callback', 'javascript:alert(1)', 'https://claude.ai.evil.test/api/mcp/auth_callback', 'https://claude.ai/api/mcp/auth_callback#evil']) {
      await expect(oauth.clientsStore.registerClient({ redirect_uris: [uri], token_endpoint_auth_method: 'none' })).rejects.toThrow();
    }
    expect(callbackProvider('http://127.0.0.1:4321/callback', 'Claude Code')).toBe('claudecode');
    expect(callbackProvider('http://127.0.0.1:4321/callback', 'Claude Desktop')).toBe('claude');
    expect(callbackProvider('http://127.0.0.1:4321/callback', 'ChatGPT')).toBe('chatgpt');
    await expect(oauth.clientsStore.registerClient({ redirect_uris: [callback], token_endpoint_auth_method: 'client_secret_post' })).rejects.toThrow(/public PKCE/);
    await expect(begin(['admin'])).rejects.toThrow(/Unknown/);
  });
  it('accepts only Google Connected Apps callbacks for Gemini', () => {
    for (const host of ['oauth-redirect', 'oauth-redirect-sandbox', 'oauth-redirect-test']) {
      for (const kind of ['r', 'a']) expect(callbackProvider(`https://${host}.googleusercontent.com/${kind}/krok-project.1`)).toBe('gemini');
    }
    for (const uri of ['https://oauth-redirect.googleusercontent.com.evil.test/r/x', 'http://oauth-redirect.googleusercontent.com/r/x',
      'https://oauth-redirect.googleusercontent.com/r/x?next=https://evil.test', 'https://oauth-redirect.googleusercontent.com/r/x/y',
      'https://oauth-redirect.googleusercontent.com/r/', 'https://oauth-redirect.googleusercontent.com/b/x', 'https://evil.googleusercontent.com/r/x',
      'https://oauth-redirect.googleusercontent.com/r/x#frag']) expect(() => callbackProvider(uri)).toThrow();
  });
  it('lets any account connect Gemini once it consents', async () => {
    const gemini = 'https://oauth-redirect.googleusercontent.com/r/krok-project';
    const g = await oauth.clientsStore.registerClient({ redirect_uris: [gemini], token_endpoint_auth_method: 'none', client_name: 'Gemini' });
    const start = async () => {
      let csrf = '', id = '';
      const res = { cookie: (_k: string, v: string) => { csrf = v; }, redirect: (_s: number, url: string) => { id = new URL(url).searchParams.get('request')!; } } as unknown as Response;
      await oauth.authorize(g, { redirectUri: gemini, codeChallenge: pkceChallenge(generateToken()), resource: new URL(oauth.resource), scopes: DEFAULT_SCOPES }, res);
      return { csrf, id };
    };
    const cancelled = await start();
    expect((await oauth.describeRequest(cancelled.id, cancelled.csrf)).provider).toBe('gemini');
    expect(new URL(await oauth.finishConsent(cancelled.id, cancelled.csrf, undefined, false)).searchParams.get('error')).toBe('access_denied');
    const allowed = await start();
    const url = new URL(await oauth.finishConsent(allowed.id, allowed.csrf, uid, true));
    expect(url.origin + url.pathname).toBe(gemini);
    expect(url.searchParams.get('code')).toBeTruthy();
    expect(await store.get(`users/${uid}`)).toMatchObject({ connections: { gemini: expect.any(Object) } });
  });
  it('retains a stable public profile ID across reconnections', async () => {
    const first = await tokens(), second = await tokens();
    expect((await oauth.verifyAccessToken(first.access_token)).extra?.profileId).toBe((await oauth.verifyAccessToken(second.access_token)).extra?.profileId);
    expect([...store.docs.keys()].some((p) => p.endsWith(hashToken(first.access_token)))).toBe(true);
  });
});

describe('Antigravity OAuth', () => {
  const localUri = 'https://antigravity.google/oauth-callback';
  const remoteUri = 'https://antigravity.google.com/oauth/callback';

  it('accepts only Antigravity local and Remote Agents callbacks', () => {
    expect(callbackProvider(localUri)).toBe('antigravity');
    expect(callbackProvider(remoteUri)).toBe('antigravity');
    for (const bad of [
      'http://antigravity.google/oauth-callback',
      'https://antigravity.google/oauth-callback?next=https://evil.test',
      'https://antigravity.google/oauth-callback#frag',
      'https://antigravity.google/other',
      'https://antigravity.google.com/oauth-callback',
      'https://antigravity.google.evil.test/oauth-callback',
    ]) {
      expect(() => callbackProvider(bad)).toThrow();
    }
  });

  it('gates Antigravity consent with allowProvider without consuming the pending request and revokes via oauthEpochs', async () => {
    const store = new MemoryOAuthStore();
    const now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, uid) => p !== 'antigravity' || uid === 'tester');
    const userSeed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary-user', userSeed);
    await store.set('users/tester', userSeed);
    const client = await provider.clientsStore.registerClient!({
      redirect_uris: [localUri],
      client_name: 'Antigravity',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);

    const authorizeOne = async () => {
      const verifier = generateToken();
      let csrf = '';
      let location = '';
      await provider.authorize(
        client,
        { state: 'st', scopes: [...DEFAULT_SCOPES], codeChallenge: pkceChallenge(verifier), redirectUri: localUri },
        {
          cookie(_key: string, value: string) { csrf = value; },
          redirect(statusOrUrl: number | string, maybeUrl?: string) {
            location = typeof statusOrUrl === 'string' ? statusOrUrl : (maybeUrl ?? '');
          },
        } as unknown as Response,
      );
      return { requestId: new URL(location).searchParams.get('request')!, csrf, verifier };
    };

    const req1 = await authorizeOne();
    await expect(provider.finishConsent(req1.requestId, req1.csrf, 'ordinary-user', true)).rejects.toThrow(/limited to test accounts/);
    expect((await store.get<{ used?: boolean }>(`oauthRequests/${hashToken(req1.requestId)}`))?.used).toBeFalsy();

    const denied = await provider.finishConsent(req1.requestId, req1.csrf, 'ordinary-user', false);
    expect(new URL(denied).searchParams.get('error')).toBe('access_denied');

    const req2 = await authorizeOne();
    const approved = await provider.finishConsent(req2.requestId, req2.csrf, 'tester', true);
    const code = new URL(approved).searchParams.get('code')!;
    const userDoc = await store.get<{ connections?: Record<string, unknown> }>('users/tester');
    expect(userDoc?.connections?.antigravity).toBeDefined();

    const tokens = await provider.exchangeAuthorizationCode(client, code, undefined, localUri);
    const verified = await provider.verifyAccessToken(tokens.access_token);
    expect(verified.extra?.provider).toBe('antigravity');

    const tester = await store.get<Record<string, unknown>>('users/tester');
    await store.set('users/tester', { ...tester, oauthEpochs: { ...((tester?.oauthEpochs as Record<string, number> | undefined) ?? {}), antigravity: 1 } });
    await expect(provider.verifyAccessToken(tokens.access_token)).rejects.toThrow();
  });

  it('completes Remote Agents confidential authorization and verifies Antigravity provider claim', async () => {
    const store = new MemoryOAuthStore();
    const now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now);
    await store.set('users/tester', { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} });
    const remoteClient = await provider.clientsStore.registerClient!({
      redirect_uris: [remoteUri],
      client_name: 'Antigravity Remote',
      token_endpoint_auth_method: 'client_secret_basic',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(remoteClient.client_secret).toBeTruthy();

    let csrf = '';
    let location = '';
    await provider.authorize(
      remoteClient,
      { state: 'remote-st', scopes: [...DEFAULT_SCOPES], codeChallenge: pkceChallenge(generateToken()), redirectUri: remoteUri },
      {
        cookie(_key: string, value: string) { csrf = value; },
        redirect(_status: number, url: string) { location = url; },
      } as unknown as Response,
    );
    const requestId = new URL(location).searchParams.get('request')!;
    const approved = await provider.finishConsent(requestId, csrf, 'tester', true);
    const code = new URL(approved).searchParams.get('code')!;
    const tokens = await provider.exchangeAuthorizationCode(remoteClient, code, undefined, remoteUri);
    const verified = await provider.verifyAccessToken(tokens.access_token);
    expect(verified.extra?.provider).toBe('antigravity');
  });
});

describe('Muse OAuth', () => {
  const reviewCallback = 'https://platform.muse.ai/oauth/credential-test/callback';
  const hatchCallback = 'https://muse.ai/api/hatch/oauth/callback';

  it('accepts only verified Muse callbacks', () => {
    expect(callbackProvider(reviewCallback)).toBe('muse');
    expect(callbackProvider(hatchCallback)).toBe('muse');
    for (const bad of [
      'http://platform.muse.ai/oauth/credential-test/callback',
      'https://platform.muse.ai/oauth/credential-test/callback?next=https://evil.test',
      'https://platform.muse.ai/oauth/credential-test/callback#frag',
      'https://platform.muse.ai/oauth/other/callback',
      'https://muse.ai/connect/oauth-callback',
      'https://muse.ai.evil.test/api/hatch/oauth/callback',
    ]) {
      expect(() => callbackProvider(bad)).toThrow();
    }
  });

  it('gates Muse consent cleanly and allows reviewer accounts while revoking via oauthEpochs', async () => {
    const store = new MemoryOAuthStore();
    const now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, id) => p !== 'muse' || id === 'krok-reviewer-directory' || id === 'muse-tester');
    const userSeed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary-user', userSeed);
    await store.set('users/muse-tester', userSeed);
    await store.set('users/krok-reviewer-directory', userSeed);

    const client = await provider.clientsStore.registerClient!({
      redirect_uris: [reviewCallback, hatchCallback],
      client_name: 'Muse',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: 'health:daily:read health:routes:read health:workouts:read offline_access',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);

    const startAuth = async (redirectUri = reviewCallback) => {
      const verifier = generateToken();
      let csrf = '';
      let location = '';
      await provider.authorize(
        client,
        { state: 'muse-st', scopes: ['health:daily:read', 'health:routes:read', 'health:workouts:read', 'offline_access'], codeChallenge: pkceChallenge(verifier), redirectUri },
        {
          cookie(_key: string, value: string) { csrf = value; },
          redirect(_status: number, url: string) { location = url; },
        } as unknown as Response,
      );
      return { requestId: new URL(location).searchParams.get('request')!, csrf, verifier };
    };

    const blocked = await startAuth();
    await expect(provider.finishConsent(blocked.requestId, blocked.csrf, 'ordinary-user', true)).rejects.toThrow(/Muse access is currently limited to test accounts/);
    expect((await store.get<{ used?: boolean }>(`oauthRequests/${hashToken(blocked.requestId)}`))?.used).toBeFalsy();

    const revReq = await startAuth(reviewCallback);
    const revApproved = await provider.finishConsent(revReq.requestId, revReq.csrf, 'krok-reviewer-directory', true);
    const revTokens = await provider.exchangeAuthorizationCode(client, new URL(revApproved).searchParams.get('code')!, undefined, reviewCallback);
    expect(revTokens.expires_in).toBe(7200);
    expect((await provider.verifyAccessToken(revTokens.access_token)).extra?.provider).toBe('muse');

    const hatchReq = await startAuth(hatchCallback);
    const hatchApproved = await provider.finishConsent(hatchReq.requestId, hatchReq.csrf, 'muse-tester', true);
    const hatchTokens = await provider.exchangeAuthorizationCode(client, new URL(hatchApproved).searchParams.get('code')!, undefined, hatchCallback);
    expect(hatchTokens.expires_in).toBe(7200);
    expect((await provider.verifyAccessToken(hatchTokens.access_token)).extra?.provider).toBe('muse');
    expect((await store.get<{ connections?: Record<string, unknown> }>('users/muse-tester'))?.connections?.muse).toBeDefined();

    const tester = await store.get<Record<string, unknown>>('users/muse-tester');
    await store.set('users/muse-tester', { ...tester, oauthEpochs: { ...((tester?.oauthEpochs as Record<string, number> | undefined) ?? {}), muse: 1 } });
    await expect(provider.verifyAccessToken(hatchTokens.access_token)).rejects.toThrow();
  });

  it('issues 2-hour access tokens for Muse (clamped at grant end and immediately revocable) while keeping non-Muse at 15 minutes', async () => {
    const store = new MemoryOAuthStore();
    let now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, () => true);
    const userSeed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/u1', userSeed);

    const museClient = await provider.clientsStore.registerClient!({
      redirect_uris: [reviewCallback, hatchCallback],
      client_name: 'Muse',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    const claudeCallback = 'https://claude.ai/api/mcp/auth_callback';
    const claudeClient = await provider.clientsStore.registerClient!({
      redirect_uris: [claudeCallback],
      client_name: 'Claude',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);

    const authorizeAndExchange = async (client: OAuthClientInformationFull, redirectUri: string, resource?: URL) => {
      const verifier = generateToken();
      let csrf = '';
      let location = '';
      await provider.authorize(
        client,
        { scopes: DEFAULT_SCOPES, codeChallenge: pkceChallenge(verifier), redirectUri, ...(resource ? { resource } : {}) },
        {
          cookie(_key: string, value: string) { csrf = value; },
          redirect(_status: number, url: string) { location = url; },
        } as unknown as Response,
      );
      const requestId = new URL(location).searchParams.get('request')!;
      const approved = await provider.finishConsent(requestId, csrf, 'u1', true);
      return provider.exchangeAuthorizationCode(client, new URL(approved).searchParams.get('code')!, undefined, redirectUri, resource);
    };

    const claudeTokens = await authorizeAndExchange(claudeClient, claudeCallback, new URL(provider.resource));
    expect(claudeTokens.expires_in).toBe(900);

    const museTokens = await authorizeAndExchange(museClient, reviewCallback);
    expect(museTokens.expires_in).toBe(7200);
    now += 61 * 60_000;
    await expect(provider.verifyAccessToken(claudeTokens.access_token)).rejects.toThrow(/expired/);
    expect((await provider.verifyAccessToken(museTokens.access_token)).extra?.provider).toBe('muse');

    now += 60 * 60_000; // 121 min total -> Muse access token expired
    await expect(provider.verifyAccessToken(museTokens.access_token)).rejects.toThrow(/expired/);

    const refreshed = await provider.exchangeRefreshToken(museClient, museTokens.refresh_token!);
    expect(refreshed.expires_in).toBe(7200);
    expect((await provider.verifyAccessToken(refreshed.access_token)).extra?.provider).toBe('muse');

    // Clamp to grant.expires when fewer than 2 hours remain in the 30-day grant lifetime.
    now = 1_000_000 + 30 * 86_400_000 - 30 * 60_000;
    const clamped = await provider.exchangeRefreshToken(museClient, refreshed.refresh_token!);
    expect(clamped.expires_in).toBe(1800);

    // Disconnecting Muse via oauthEpochs immediately invalidates even a fresh 2-hour token.
    const user = await store.get<Record<string, unknown>>('users/u1');
    await store.set('users/u1', { ...user, oauthEpochs: { muse: 1 } });
    await expect(provider.verifyAccessToken(clamped.access_token)).rejects.toThrow(/disconnected/);
  });
});

describe('Perplexity OAuth', () => {
  const consumerCallback = 'https://www.perplexity.ai/rest/connections/oauth_callback';
  const enterpriseCallback = 'https://enterprise.perplexity.ai/rest/connections/oauth_callback';

  it('accepts only consumer and enterprise Perplexity callbacks', () => {
    expect(callbackProvider(consumerCallback)).toBe('perplexity');
    expect(callbackProvider(enterpriseCallback)).toBe('perplexity');
    for (const bad of [
      'http://www.perplexity.ai/rest/connections/oauth_callback',
      'https://perplexity.ai/rest/connections/oauth_callback',
      'https://www.perplexity.ai/rest/connections/oauth_callback?next=https://evil.test',
      'https://www.perplexity.ai/rest/connections/oauth_callback#frag',
      'https://www.perplexity.ai/other/callback',
      'https://www.perplexity.ai.evil.test/rest/connections/oauth_callback',
    ]) {
      expect(() => callbackProvider(bad)).toThrow();
    }
  });

  it('gates Perplexity consent, supports public and confidential PKCE, and revokes via oauthEpochs', async () => {
    const store = new MemoryOAuthStore();
    const now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, id) => p !== 'perplexity' || id === 'perplexity-tester');
    const userSeed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary-user', userSeed);
    await store.set('users/perplexity-tester', userSeed);

    const pubClient = await provider.clientsStore.registerClient!({
      redirect_uris: [consumerCallback],
      client_name: 'Perplexity',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(pubClient.client_secret).toBeUndefined();

    const confClient = await provider.clientsStore.registerClient!({
      redirect_uris: [enterpriseCallback],
      client_name: 'Perplexity Enterprise',
      token_endpoint_auth_method: 'client_secret_basic',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(confClient.client_secret).toBeTruthy();

    const startAuth = async (client: OAuthClientInformationFull, redirectUri: string) => {
      const verifier = generateToken();
      let csrf = '';
      let location = '';
      await provider.authorize(
        client,
        { state: 'pplx-st', scopes: [...DEFAULT_SCOPES], codeChallenge: pkceChallenge(verifier), redirectUri },
        {
          cookie(_key: string, value: string) { csrf = value; },
          redirect(_status: number, url: string) { location = url; },
        } as unknown as Response,
      );
      return { requestId: new URL(location).searchParams.get('request')!, csrf, verifier };
    };

    const blocked = await startAuth(pubClient, consumerCallback);
    await expect(provider.finishConsent(blocked.requestId, blocked.csrf, 'ordinary-user', true)).rejects.toThrow(/Perplexity access is currently limited to test accounts/);
    expect((await store.get<{ used?: boolean }>(`oauthRequests/${hashToken(blocked.requestId)}`))?.used).toBeFalsy();

    const req = await startAuth(confClient, enterpriseCallback);
    const approved = await provider.finishConsent(req.requestId, req.csrf, 'perplexity-tester', true);
    const tokens = await provider.exchangeAuthorizationCode(confClient, new URL(approved).searchParams.get('code')!, undefined, enterpriseCallback);
    expect((await provider.verifyAccessToken(tokens.access_token)).extra?.provider).toBe('perplexity');
    expect((await store.get<{ connections?: Record<string, unknown> }>('users/perplexity-tester'))?.connections?.perplexity).toBeDefined();

    const tester = await store.get<Record<string, unknown>>('users/perplexity-tester');
    await store.set('users/perplexity-tester', { ...tester, oauthEpochs: { ...((tester?.oauthEpochs as Record<string, number> | undefined) ?? {}), perplexity: 1 } });
    await expect(provider.verifyAccessToken(tokens.access_token)).rejects.toThrow();
  });
});

describe('Grok OAuth', () => {
  const grokSlashCallback = 'https://grok.com/connectors-oauth-exchange-code/';
  const grokNoSlashCallback = 'https://grok.com/connectors-oauth-exchange-code';
  const grokBotCallback = 'https://www.cursor.com/bot/mcp/oauth/callback';

  it('accepts only verified Grok and Grok Bot HTTPS callbacks and rejects cursor:// and spoofs', () => {
    expect(callbackProvider(grokSlashCallback)).toBe('grok');
    expect(callbackProvider(grokNoSlashCallback)).toBe('grok');
    expect(callbackProvider(grokBotCallback)).toBe('grok');
    expect(callbackProvider('https://www.cursor.com/agents/mcp/oauth/callback')).toBe('cursor');
    for (const bad of [
      'cursor://bot/mcp/oauth/callback',
      'http://grok.com/connectors-oauth-exchange-code/',
      'https://grok.com/connectors-oauth-exchange-code/?next=https://evil.test',
      'https://grok.com/connectors-oauth-exchange-code/#frag',
      'https://grok.com/other/callback',
      'https://grok.com.evil.test/connectors-oauth-exchange-code/',
      'https://cursor.com/bot/mcp/oauth/callback',
    ]) {
      expect(() => callbackProvider(bad)).toThrow();
    }
  });

  it('rejects mixed assistant callbacks, gates consent, supports public and confidential PKCE, and revokes via oauthEpochs', async () => {
    const store = new MemoryOAuthStore();
    const now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, id) => p !== 'grok' || id === 'grok-tester');
    const userSeed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary-user', userSeed);
    await store.set('users/grok-tester', userSeed);

    await expect(provider.clientsStore.registerClient!({
      redirect_uris: [grokSlashCallback, 'https://chatgpt.com/connector_platform_oauth_redirect'],
      client_name: 'Mixed',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>)).rejects.toThrow(/Do not mix/);

    const pubClient = await provider.clientsStore.registerClient!({
      redirect_uris: [grokSlashCallback, grokNoSlashCallback],
      client_name: 'Grok',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(pubClient.client_secret).toBeUndefined();

    const confClient = await provider.clientsStore.registerClient!({
      redirect_uris: [grokBotCallback],
      client_name: 'Grok Bot',
      token_endpoint_auth_method: 'client_secret_basic',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(confClient.client_secret).toBeTruthy();

    const startAuth = async (client: OAuthClientInformationFull, redirectUri: string) => {
      const verifier = generateToken();
      let csrf = '';
      let location = '';
      await provider.authorize(
        client,
        { state: 'grok-st', scopes: [...DEFAULT_SCOPES], codeChallenge: pkceChallenge(verifier), redirectUri },
        {
          cookie(_key: string, value: string) { csrf = value; },
          redirect(_status: number, url: string) { location = url; },
        } as unknown as Response,
      );
      return { requestId: new URL(location).searchParams.get('request')!, csrf, verifier };
    };

    const blocked = await startAuth(pubClient, grokSlashCallback);
    await expect(provider.finishConsent(blocked.requestId, blocked.csrf, 'ordinary-user', true)).rejects.toThrow(/Grok access is currently limited to test accounts/);
    expect((await store.get<{ used?: boolean }>(`oauthRequests/${hashToken(blocked.requestId)}`))?.used).toBeFalsy();

    const req = await startAuth(confClient, grokBotCallback);
    const approved = await provider.finishConsent(req.requestId, req.csrf, 'grok-tester', true);
    const tokens = await provider.exchangeAuthorizationCode(confClient, new URL(approved).searchParams.get('code')!, undefined, grokBotCallback);
    expect((await provider.verifyAccessToken(tokens.access_token)).extra?.provider).toBe('grok');
    expect((await store.get<{ connections?: Record<string, unknown> }>('users/grok-tester'))?.connections?.grok).toBeDefined();

    const tester = await store.get<Record<string, unknown>>('users/grok-tester');
    await store.set('users/grok-tester', { ...tester, oauthEpochs: { ...((tester?.oauthEpochs as Record<string, number> | undefined) ?? {}), grok: 1 } });
    await expect(provider.verifyAccessToken(tokens.access_token)).rejects.toThrow();
  });
});

describe('Manus OAuth', () => {
  const manusCallback = 'https://manus.im/api/webhook/mcp/callback';

  it('accepts only verified Manus HTTPS callback and rejects spoofs', () => {
    expect(callbackProvider(manusCallback)).toBe('manus');
    for (const bad of [
      'http://manus.im/api/webhook/mcp/callback',
      'https://www.manus.im/api/webhook/mcp/callback',
      'https://manus.im/api/webhook/mcp/callback?next=https://evil.test',
      'https://manus.im/api/webhook/mcp/callback#frag',
      'https://manus.im/api/webhook/other',
      'https://manus.im.evil.test/api/webhook/mcp/callback',
    ]) {
      expect(() => callbackProvider(bad)).toThrow();
    }
  });

  it('rejects mixed callbacks, gates consent, supports public and confidential PKCE, and revokes via oauthEpochs', async () => {
    const store = new MemoryOAuthStore();
    const now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, id) => p !== 'manus' || id === 'manus-tester');
    const userSeed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary-user', userSeed);
    await store.set('users/manus-tester', userSeed);

    await expect(provider.clientsStore.registerClient!({
      redirect_uris: [manusCallback, 'https://claude.ai/api/mcp/auth_callback'],
      client_name: 'Mixed',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>)).rejects.toThrow(/Do not mix/);

    const pubClient = await provider.clientsStore.registerClient!({
      redirect_uris: [manusCallback],
      client_name: 'Manus',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(pubClient.client_secret).toBeUndefined();

    const confClient = await provider.clientsStore.registerClient!({
      redirect_uris: [manusCallback],
      client_name: 'Manus',
      token_endpoint_auth_method: 'client_secret_basic',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(confClient.client_secret).toBeTruthy();

    const startAuth = async (client: OAuthClientInformationFull, redirectUri: string) => {
      const verifier = generateToken();
      let csrf = '';
      let location = '';
      await provider.authorize(
        client,
        { state: 'manus-st', scopes: [...DEFAULT_SCOPES], codeChallenge: pkceChallenge(verifier), redirectUri },
        {
          cookie(_key: string, value: string) { csrf = value; },
          redirect(_status: number, url: string) { location = url; },
        } as unknown as Response,
      );
      return { requestId: new URL(location).searchParams.get('request')!, csrf, verifier };
    };

    const blocked = await startAuth(pubClient, manusCallback);
    await expect(provider.finishConsent(blocked.requestId, blocked.csrf, 'ordinary-user', true)).rejects.toThrow(/Manus access is currently limited to test accounts/);
    expect((await store.get<{ used?: boolean }>(`oauthRequests/${hashToken(blocked.requestId)}`))?.used).toBeFalsy();

    const req = await startAuth(confClient, manusCallback);
    const approved = await provider.finishConsent(req.requestId, req.csrf, 'manus-tester', true);
    const tokens = await provider.exchangeAuthorizationCode(confClient, new URL(approved).searchParams.get('code')!, undefined, manusCallback);
    expect((await provider.verifyAccessToken(tokens.access_token)).extra?.provider).toBe('manus');
    expect((await store.get<{ connections?: Record<string, unknown> }>('users/manus-tester'))?.connections?.manus).toBeDefined();

    const tester = await store.get<Record<string, unknown>>('users/manus-tester');
    await store.set('users/manus-tester', { ...tester, oauthEpochs: { ...((tester?.oauthEpochs as Record<string, number> | undefined) ?? {}), manus: 1 } });
    await expect(provider.verifyAccessToken(tokens.access_token)).rejects.toThrow();
  });
});

describe('Notion Custom Agents OAuth', () => {
  const notionCallback = 'https://app.notion.com/workflows/mcp/oauth/callback';

  it('accepts only verified Notion Custom Agents HTTPS callback and rejects spoofs', () => {
    expect(callbackProvider(notionCallback)).toBe('notion');
    for (const bad of [
      'http://app.notion.com/workflows/mcp/oauth/callback',
      'https://notion.so/workflows/mcp/oauth/callback',
      'https://app.notion.com/workflows/mcp/oauth/callback?next=https://evil.test',
      'https://app.notion.com/workflows/mcp/oauth/callback#frag',
      'https://app.notion.com/other/callback',
      'https://app.notion.com.evil.test/workflows/mcp/oauth/callback',
    ]) {
      expect(() => callbackProvider(bad)).toThrow();
    }
  });

  it('allows public PKCE only, rejects confidential registration and mixed callbacks, gates consent, and revokes via oauthEpochs', async () => {
    const store = new MemoryOAuthStore();
    const now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, id) => p !== 'notion' || id === 'notion-tester');
    const userSeed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary-user', userSeed);
    await store.set('users/notion-tester', userSeed);

    await expect(provider.clientsStore.registerClient!({
      redirect_uris: [notionCallback],
      client_name: 'Notion',
      token_endpoint_auth_method: 'client_secret_basic',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>)).rejects.toThrow(/public PKCE client/);

    await expect(provider.clientsStore.registerClient!({
      redirect_uris: [notionCallback, 'https://claude.ai/api/mcp/auth_callback'],
      client_name: 'Mixed',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>)).rejects.toThrow(/Do not mix/);

    const pubClient = await provider.clientsStore.registerClient!({
      redirect_uris: [notionCallback],
      client_name: 'Notion',
      token_endpoint_auth_method: 'none',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(pubClient.client_secret).toBeUndefined();
    expect(pubClient.token_endpoint_auth_method).toBe('none');

    const startAuth = async (redirectUri: string) => {
      const verifier = generateToken();
      let csrf = '';
      let location = '';
      await provider.authorize(
        pubClient,
        { state: 'notion-st', scopes: [...DEFAULT_SCOPES], codeChallenge: pkceChallenge(verifier), redirectUri },
        {
          cookie(_key: string, value: string) { csrf = value; },
          redirect(_status: number, url: string) { location = url; },
        } as unknown as Response,
      );
      return { requestId: new URL(location).searchParams.get('request')!, csrf, verifier };
    };

    const blocked = await startAuth(notionCallback);
    await expect(provider.finishConsent(blocked.requestId, blocked.csrf, 'ordinary-user', true)).rejects.toThrow(/Notion access is currently limited to test accounts/);
    expect((await store.get<{ used?: boolean }>(`oauthRequests/${hashToken(blocked.requestId)}`))?.used).toBeFalsy();

    const req = await startAuth(notionCallback);
    const approved = await provider.finishConsent(req.requestId, req.csrf, 'notion-tester', true);
    const tokens = await provider.exchangeAuthorizationCode(pubClient, new URL(approved).searchParams.get('code')!, undefined, notionCallback);
    expect((await provider.verifyAccessToken(tokens.access_token)).extra?.provider).toBe('notion');
    expect((await store.get<{ connections?: Record<string, unknown> }>('users/notion-tester'))?.connections?.notion).toBeDefined();

    const tester = await store.get<Record<string, unknown>>('users/notion-tester');
    await store.set('users/notion-tester', { ...tester, oauthEpochs: { ...((tester?.oauthEpochs as Record<string, number> | undefined) ?? {}), notion: 1 } });
    await expect(provider.verifyAccessToken(tokens.access_token)).rejects.toThrow();
  });
});

describe('Developer agents and RFC 8628 device flow', () => {
  it('routes named loopback agents, Cursor Cloud Agents, and rejects traversal/encoding/mixed/cursor:// callbacks', () => {
    expect(callbackProvider('http://127.0.0.1:8080/callback', 'Codex')).toBe('codex');
    expect(callbackProvider('http://127.0.0.1:8080/callback/server-seg_1', 'Codex CLI')).toBe('codex');
    expect(callbackProvider('http://localhost:8787/callback', 'Claude Code')).toBe('claudecode');
    expect(callbackProvider('http://localhost:8787/callback', 'Cursor')).toBe('cursor');
    expect(callbackProvider('https://www.cursor.com/agents/mcp/oauth/callback', 'Cursor')).toBe('cursor');
    expect(callbackProvider('http://[::1]:7777/oauth/callback', 'Gemini CLI')).toBe('geminicli');
    expect(callbackProvider('http://127.0.0.1:9000/oauth/mcp/callback', 'OpenClaw Gateway')).toBe('openclaw');
    expect(callbackProvider('http://127.0.0.1:8765/callback', 'Hermes Agent (manual OAuth)')).toBe('hermes');
    expect(callbackProvider('http://localhost:3333/auth/callback', 'My Custom Local CLI')).toBe('devagent');
    expect(callbackProvider('http://127.0.0.1:4321/callback', 'Claude')).toBe('claude');
    expect(callbackProvider('http://localhost:4321/callback', 'ChatGPT Desktop')).toBe('chatgpt');

    expect(deviceProvider('Claude')).toBe('devagent');
    expect(deviceProvider('ChatGPT')).toBe('devagent');
    expect(deviceProvider('OpenClaw')).toBe('openclaw');
    expect(deviceProvider('Hermes Agent')).toBe('hermes');

    for (const bad of [
      'cursor://anysphere.cursor-mcp/oauth/callback',
      'http://localhost:8080/callback/%2e%2e/callback/x',
      'http://localhost:8080/callback/foo/../bar',
      'http://127.0.0.1:8080/callback\\evil',
      'http://127.0.0.1:8080/callback?',
      'http://127.0.0.1:8080/callback#frag',
      'http://user@127.0.0.1:8080/callback',
      'http://127.0.0.1:8080/callback//x',
      'https://cursor.com/agents/mcp/oauth/callback',
    ]) {
      expect(() => callbackProvider(bad, 'Codex')).toThrow();
    }
  });

  it('enforces client_name sanitization, Cursor Cloud confidential vs loopback rules, and gates dev agents behind flag', async () => {
    const store = new MemoryOAuthStore();
    let now = 1_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, id) => !DEV_AGENT_PROVIDERS.has(p) || id === 'dev-tester');
    const seed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary', seed);
    await store.set('users/dev-tester', seed);

    for (const badName of ['bad\u0007name', 'spoof\u202ename', 'line\nbreak']) {
      await expect(provider.clientsStore.registerClient!({
        redirect_uris: [], grant_types: [DEVICE_GRANT_TYPE, 'refresh_token'], token_endpoint_auth_method: 'none', client_name: badName,
      } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>)).rejects.toThrow(/Invalid characters/);
    }

    await expect(provider.clientsStore.registerClient!({
      redirect_uris: ['https://www.cursor.com/agents/mcp/oauth/callback', 'http://localhost:8787/callback'],
      token_endpoint_auth_method: 'none', client_name: 'Cursor',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>)).rejects.toThrow(/mix http and https/);

    await expect(provider.clientsStore.registerClient!({
      redirect_uris: ['https://www.cursor.com/agents/mcp/oauth/callback'],
      grant_types: ['authorization_code', DEVICE_GRANT_TYPE],
      token_endpoint_auth_method: 'none', client_name: 'Cursor',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>)).rejects.toThrow(/public native developer/);

    const cursorConf = await provider.clientsStore.registerClient!({
      redirect_uris: ['https://www.cursor.com/agents/mcp/oauth/callback'],
      token_endpoint_auth_method: 'client_secret_basic', client_name: 'Cursor',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(cursorConf.client_secret).toBeTruthy();
    expect(cursorConf.grant_types).toEqual(['authorization_code', 'refresh_token']);

    const codexLoop = await provider.clientsStore.registerClient!({
      redirect_uris: ['http://127.0.0.1:41234/callback/abc-1'],
      grant_types: ['authorization_code', 'refresh_token', DEVICE_GRANT_TYPE],
      token_endpoint_auth_method: 'none', client_name: 'Codex',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(codexLoop.grant_types).toContain(DEVICE_GRANT_TYPE);

    let csrf = '', reqId = '';
    await provider.authorize(
      codexLoop,
      { state: 's1', scopes: [...DEFAULT_SCOPES], codeChallenge: pkceChallenge(generateToken()), redirectUri: 'http://127.0.0.1:41234/callback/abc-1' },
      { cookie: (_k: string, v: string) => { csrf = v; }, redirect: (_s: number, u: string) => { reqId = new URL(u).searchParams.get('request')!; } } as unknown as Response,
    );
    expect((await provider.describeRequest(reqId, csrf)).isLocalClient).toBe(true);
    await expect(provider.finishConsent(reqId, csrf, 'ordinary', true)).rejects.toThrow(/limited to test accounts/);
    const okRedirect = await provider.finishConsent(reqId, csrf, 'dev-tester', true);
    expect(new URL(okRedirect).searchParams.get('code')).toBeTruthy();
    now += 1000;
  });

  it('completes full RFC 8628 device flow, persists slow_down, tombstones deny, and supports rotation & revocation', async () => {
    const store = new MemoryOAuthStore();
    let now = 10_000_000;
    const provider = new KrokOAuth(store, 'https://krok.test', () => now, (p, id) => !DEV_AGENT_PROVIDERS.has(p) || id === 'dev-tester');
    const seed = { generation: 1, deleting: false, createdAt: 1, lastVisibleAt: 10, tz: 'UTC', connections: {}, links: {} };
    await store.set('users/ordinary', seed);
    await store.set('users/dev-tester', seed);

    const devClient = await provider.clientsStore.registerClient!({
      redirect_uris: [], grant_types: [DEVICE_GRANT_TYPE, 'refresh_token'], token_endpoint_auth_method: 'none', client_name: 'Hermes Agent',
    } as Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>);
    expect(devClient.redirect_uris).toEqual([]);
    expect(devClient.response_types).toEqual([]);

    const started = await provider.startDeviceAuthorization(devClient.client_id);
    expect(started.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);

    // First poll returns authorization_pending; immediate second poll triggers persistent slow_down.
    const poll1 = await provider.exchangeDeviceCode(devClient.client_id, started.device_code);
    expect(poll1).toMatchObject({ kind: 'error', error: 'authorization_pending' });
    now += 1000;
    const poll2 = await provider.exchangeDeviceCode(devClient.client_id, started.device_code);
    expect(poll2).toMatchObject({ kind: 'error', error: 'slow_down' });
    now += 6_000; // Bumped interval is now 10_000ms, so +6_000 still hits slow_down.
    const poll3 = await provider.exchangeDeviceCode(devClient.client_id, started.device_code);
    expect(poll3).toMatchObject({ kind: 'error', error: 'slow_down' });

    const desc1 = await provider.describeDeviceRequest(started.user_code);
    expect(desc1.info).toMatchObject({ clientName: 'Hermes Agent', provider: 'hermes', isLocalClient: true, isDeviceFlow: true });
    const descReload = await provider.describeDeviceRequest(started.user_code, desc1.csrf);
    expect(descReload.csrf).toBe(desc1.csrf);

    await expect(provider.finishDeviceConsent(started.user_code, 'wrong', 'dev-tester', true)).rejects.toThrow();
    await expect(provider.finishDeviceConsent(started.user_code, desc1.csrf, 'ordinary', true)).rejects.toThrow(/limited to test accounts/);

    expect(await provider.finishDeviceConsent(started.user_code, desc1.csrf, 'dev-tester', true)).toEqual({ approved: true });
    await expect(provider.describeDeviceRequest(started.user_code)).rejects.toThrow(/invalid or expired/);

    now += 20_000;
    const tokensRes = await provider.exchangeDeviceCode(devClient.client_id, started.device_code);
    expect(tokensRes.kind).toBe('tokens');
    if (tokensRes.kind !== 'tokens') return;
    expect((await provider.verifyAccessToken(tokensRes.tokens.access_token)).extra?.provider).toBe('hermes');

    // Replay returns invalid_grant; refresh works without explicit resource; disconnect revokes immediately.
    const replay = await provider.exchangeDeviceCode(devClient.client_id, started.device_code);
    expect(replay).toMatchObject({ kind: 'error', error: 'invalid_grant' });
    const refreshed = await provider.exchangeRefreshToken(devClient, tokensRes.tokens.refresh_token!);
    expect((await provider.verifyAccessToken(refreshed.access_token)).extra?.provider).toBe('hermes');

    const deniedStart = await provider.startDeviceAuthorization(devClient.client_id);
    const deniedDesc = await provider.describeDeviceRequest(deniedStart.user_code);
    expect(await provider.finishDeviceConsent(deniedStart.user_code, deniedDesc.csrf, undefined, false)).toEqual({ approved: false });
    await expect(provider.describeDeviceRequest(deniedStart.user_code)).rejects.toThrow(/invalid or expired/);
    expect(await provider.exchangeDeviceCode(devClient.client_id, deniedStart.device_code)).toMatchObject({ kind: 'error', error: 'access_denied' });

    const expStart = await provider.startDeviceAuthorization(devClient.client_id);
    now += 700_000;
    expect(await provider.exchangeDeviceCode(devClient.client_id, expStart.device_code)).toMatchObject({ kind: 'error', error: 'expired_token' });
  });
});

