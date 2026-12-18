import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { InvalidClientError, InvalidClientMetadataError, InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { generateToken, hashToken, TOKEN_RE } from './tokens.js';
import type { OAuthStore, OAuthTransaction } from './oauth-store.js';
import type { UserDoc } from '../store/types.js';
import { LIMITS, isReviewerUid, type Provider } from '../config.js';
import { log } from '../log.js';

export const OAUTH_SCOPES = ['health:workouts:read', 'health:daily:read', 'health:events:read', 'health:profile:read', 'health:routes:read', 'health:routes:full', 'offline_access'];
export const DEFAULT_SCOPES = ['health:workouts:read', 'health:daily:read', 'health:routes:read', 'offline_access'];
export const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
const ACCESS_MS = 15 * 60_000;
// Muse requires access tokens lasting at least 1 hour even with refresh tokens; 2 hours leaves
// margin for clock/storage skew while remaining immediately revocable via activeGrant.
const MUSE_ACCESS_MS = 2 * 60 * 60_000;
const GRANT_MS = 30 * 86_400_000;
// Long enough for a new user to install the app, connect Apple Health and come back to this page (was 10 minutes).
const REQUEST_MS = 30 * 60_000;
const DEVICE_EXPIRES_MS = 10 * 60_000;
const DEVICE_INTERVAL_MS = 5_000;
const DEVICE_MAX_INTERVAL_MS = 30_000;
const DEVICE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;
// Firebase Hosting forwards only __session to rewritten Cloud Functions.
export const CONSENT_COOKIE = '__session';

interface Pending {
  clientId: string; name: string; provider: Provider; redirectUri: string; state?: string;
  challenge: string; resource: string; scopes: string[]; csrfHash: string;
  expires: number; used?: boolean;
}
interface Grant {
  uid: string; clientId: string; provider: Provider; scopes: string[]; generation: number;
  epoch: number; expires: number; revoked: boolean;
}
interface Credential {
  kind: 'code' | 'access' | 'refresh'; uid: string; grantId: string; clientId: string;
  resource: string; scopes: string[]; expires: number; used?: boolean;
  challenge?: string; redirectUri?: string;
}
interface DeviceRequest {
  clientId: string; name: string; provider: Provider; normCode: string; resource: string; scopes: string[];
  csrfHash?: string; status: 'pending' | 'approved' | 'denied' | 'consumed'; uid?: string; grantId?: string;
  createdAt: number; expires: number; intervalMs: number; lastPolledAt?: number;
}
interface DeviceUserCodeLookup {
  deviceCodeHash: string;
  expires: number;
}
export type DeviceTokenExchangeResult =
  | { kind: 'tokens'; tokens: OAuthTokens }
  | { kind: 'error'; status: 400 | 401; error: string; error_description: string; quiet?: boolean };

const GEMINI_CALLBACK_ORIGINS = new Set(['https://oauth-redirect.googleusercontent.com',
  'https://oauth-redirect-sandbox.googleusercontent.com', 'https://oauth-redirect-test.googleusercontent.com']);
const ANTIGRAVITY_LOCAL_CALLBACK = 'https://antigravity.google/oauth-callback';
const ANTIGRAVITY_REMOTE_CALLBACK = 'https://antigravity.google.com/oauth/callback';
const ANTIGRAVITY_CALLBACKS = new Set([ANTIGRAVITY_LOCAL_CALLBACK, ANTIGRAVITY_REMOTE_CALLBACK]);
const MUSE_CALLBACKS = new Set([
  'https://platform.muse.ai/oauth/credential-test/callback',
  'https://muse.ai/api/hatch/oauth/callback',
]);
const PERPLEXITY_CALLBACKS = new Set([
  'https://www.perplexity.ai/rest/connections/oauth_callback',
  'https://enterprise.perplexity.ai/rest/connections/oauth_callback',
]);
const GROK_CALLBACKS = new Set([
  'https://grok.com/connectors-oauth-exchange-code/',
  'https://grok.com/connectors-oauth-exchange-code',
  'https://www.cursor.com/bot/mcp/oauth/callback',
]);
const MANUS_CALLBACKS = new Set([
  'https://manus.im/api/webhook/mcp/callback',
]);
const NOTION_CALLBACKS = new Set([
  'https://app.notion.com/workflows/mcp/oauth/callback',
]);
const CURSOR_CLOUD_CALLBACK = 'https://www.cursor.com/agents/mcp/oauth/callback';
export const DEV_AGENT_PROVIDERS: ReadonlySet<Provider> = new Set([
  'codex', 'claudecode', 'cursor', 'geminicli', 'openclaw', 'hermes', 'devagent',
]);
const OPTIONAL_RESOURCE_PROVIDERS: ReadonlySet<Provider> = new Set([
  'gemini', 'antigravity', 'muse', 'perplexity', 'grok', 'manus', 'notion', ...DEV_AGENT_PROVIDERS,
]);
const CONFIDENTIAL_ALLOWING_PROVIDERS: ReadonlySet<Provider> = new Set(['gemini', 'perplexity', 'grok', 'manus']);
const PROVIDER_DISPLAY_NAME: Record<Provider, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  muse: 'Muse',
  perplexity: 'Perplexity',
  grok: 'Grok',
  manus: 'Manus',
  notion: 'Notion',
  codex: 'Codex',
  claudecode: 'Claude Code',
  cursor: 'Cursor',
  geminicli: 'Gemini CLI',
  openclaw: 'OpenClaw',
  hermes: 'Hermes Agent',
  devagent: 'Developer Agent',
};

export const normalizeUserCode = (raw: string) => raw.replace(/[\s-]+/g, '').toUpperCase();
const formatUserCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;
const hashesEqual = (storedHex: string | undefined, expectedHex: string): boolean => {
  if (!storedHex || storedHex.length !== expectedHex.length) return false;
  return timingSafeEqual(Buffer.from(storedHex), Buffer.from(expectedHex));
};
function generateUserCode(): string {
  let code = '';
  while (code.length < 8) {
    for (const byte of randomBytes(16)) {
      if (byte >= 240) continue; // Rejection sampling for 20-symbol alphabet (zero modulo bias).
      code += DEVICE_ALPHABET[byte % DEVICE_ALPHABET.length]!;
      if (code.length === 8) break;
    }
  }
  return code;
}
function sanitizeClientName(raw: unknown): string {
  if (raw === undefined) return 'MCP client';
  if (typeof raw !== 'string') throw new InvalidClientMetadataError('Invalid client name.');
  // Block C0/DEL/C1 control characters and Unicode Bidi overrides used for spoofing display names.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(raw)) {
    throw new InvalidClientMetadataError('Invalid characters in client name.');
  }
  const trimmed = raw.trim();
  if (trimmed.length > 100) throw new InvalidClientMetadataError('Client name is too long.');
  return trimmed.length === 0 ? 'MCP client' : trimmed;
}
function matchDevAgentName(name: string): Provider | undefined {
  if (/claude[\s_-]*code/i.test(name)) return 'claudecode';
  if (/codex/i.test(name)) return 'codex';
  if (/cursor/i.test(name)) return 'cursor';
  if (/gemini[\s_-]*cli/i.test(name)) return 'geminicli';
  if (/open[\s_-]*claw/i.test(name)) return 'openclaw';
  if (/hermes/i.test(name)) return 'hermes';
  return undefined;
}
/** Maps loopback native client names to named developer agents, keeping legacy Claude/ChatGPT desktop aliases intact. */
export function loopbackProvider(name = ''): Provider {
  return matchDevAgentName(name)
    ?? (/claude/i.test(name) ? 'claude' : /chatgpt|openai/i.test(name) ? 'chatgpt' : 'devagent');
}
/** Maps headless RFC 8628 device clients strictly to dev-agent providers (never claude/chatgpt or cloud connectors). */
export function deviceProvider(name = ''): Provider {
  return matchDevAgentName(name) ?? 'devagent';
}

/** Only supported host callbacks and native loopback clients can register.
 * Never fetch client URLs: DCR avoids a client-metadata SSRF surface. */
export function callbackProvider(uri: string, name = ''): Provider {
  let u: URL;
  try { u = new URL(uri); } catch { throw new InvalidClientMetadataError('Invalid callback URL.'); }
  if (u.username || u.password || u.hash) throw new InvalidClientMetadataError('Invalid callback URL.');
  if (u.origin === 'https://claude.ai' && u.pathname === '/api/mcp/auth_callback' && !u.search) return 'claude';
  if (u.origin === 'https://chatgpt.com' && !u.search && (
    u.pathname === '/connector_platform_oauth_redirect' || /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(u.pathname)
  )) return 'chatgpt';
  // Google's Connected Apps callbacks (developers.google.com/connected-apps/mcp/oauth): oauth-redirect[-sandbox|-test]
  // .googleusercontent.com, path /r/<project> or /a/<project>.
  if (GEMINI_CALLBACK_ORIGINS.has(u.origin) && !u.search && /^\/[ra]\/[A-Za-z0-9._-]+$/.test(u.pathname)) return 'gemini';
  if (!u.search && ANTIGRAVITY_CALLBACKS.has(`${u.origin}${u.pathname}`)) return 'antigravity';
  if (!u.search && MUSE_CALLBACKS.has(`${u.origin}${u.pathname}`)) return 'muse';
  if (!u.search && PERPLEXITY_CALLBACKS.has(`${u.origin}${u.pathname}`)) return 'perplexity';
  if (!u.search && GROK_CALLBACKS.has(`${u.origin}${u.pathname}`)) return 'grok';
  if (!u.search && MANUS_CALLBACKS.has(`${u.origin}${u.pathname}`)) return 'manus';
  if (!u.search && NOTION_CALLBACKS.has(`${u.origin}${u.pathname}`)) return 'notion';
  if (!u.search && `${u.origin}${u.pathname}` === CURSOR_CLOUD_CALLBACK) return 'cursor';
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) {
    // Reject ?, #, \, %, @, double slashes and dot-segments in the raw URI before WHATWG URL normalization hides them.
    if (/[?#\\%@]/.test(uri)) throw new InvalidClientMetadataError('Invalid loopback callback URL.');
    const authMatch = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?(\/.*)?$/.exec(uri);
    const rawPath = authMatch?.[1] ?? '/';
    if (!authMatch || /\/\.\.?(\/|$)/.test(rawPath) || rawPath.includes('//')) {
      throw new InvalidClientMetadataError('Invalid loopback callback URL.');
    }
    const fixedPaths = ['/callback', '/auth/callback', '/oauth/callback', '/oauth/mcp/callback'];
    if (fixedPaths.includes(u.pathname) || /^\/callback\/[A-Za-z0-9._-]{1,64}$/.test(u.pathname)) {
      return loopbackProvider(name);
    }
  }
  throw new InvalidClientMetadataError('Use a supported ChatGPT, Claude, Gemini, Antigravity, Muse, Perplexity, Grok, Manus, Notion, Cursor, or native loopback callback.');
}

export class KrokOAuth implements OAuthServerProvider {
  readonly resource: string;
  readonly issuer: string;
  constructor(
    readonly store: OAuthStore,
    baseUrl: string,
    private readonly now = Date.now,
    private readonly allowProvider: (provider: Provider, uid: string) => boolean = () => true,
  ) {
    const base = new URL(baseUrl);
    if (base.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(base.hostname)) throw new Error('OAuth requires HTTPS.');
    this.issuer = `${base.origin}/`;
    this.resource = `${base.origin}/mcp`;
  }
  readonly clientsStore = {
    getClient: async (id: string): Promise<OAuthClientInformationFull | undefined> => {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return undefined;
      const stored = await this.store.get<OAuthClientInformationFull & { client_secret_hash?: string }>(`oauthClients/${id}`);
      if (!stored) return undefined;
      const client: OAuthClientInformationFull & { client_secret_hash?: string } = { ...stored };
      delete client.client_secret_hash;
      return client;
    },
    registerClient: async (client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>): Promise<OAuthClientInformationFull> => {
      try { return await this.register(client); } catch (error) {
        // Registration failures are otherwise invisible. Callback URLs are host callbacks (no query), never credentials.
        log.warn('oauth registration rejected', { reason: error instanceof Error ? error.message : 'error',
          mode: String(client.token_endpoint_auth_method ?? 'unset'), count: client.redirect_uris?.length ?? 0,
          note: `callbacks=${(client.redirect_uris ?? []).map((u) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return 'invalid'; } }).join(',')} grants=${(client.grant_types ?? []).join(',')} responses=${(client.response_types ?? []).join(',')} scope=${client.scope ?? ''}` });
        throw error;
      }
    },
  };
  /** Gemini, Perplexity, Grok, Manus, Antigravity Remote Agents and Cursor Cloud Agents may register confidential clients;
   * Claude, ChatGPT, Muse, Notion, Antigravity local surfaces, loopback clients and device clients stay public PKCE/device clients.
   * Only a hash of a client secret is stored; the secret is returned once. */
  private async register(client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>): Promise<OAuthClientInformationFull> {
    const clientName = sanitizeClientName(client.client_name);
    const allowedGrants = ['authorization_code', 'refresh_token', DEVICE_GRANT_TYPE];
    if (client.grant_types?.some((g) => !allowedGrants.includes(g)) || client.response_types?.some((r) => r !== 'code')) {
      throw new InvalidClientMetadataError('Unsupported grant_types or response_types.');
    }
    const requestedGrants = client.grant_types ?? ['authorization_code', 'refresh_token'];
    const wantsDevice = requestedGrants.includes(DEVICE_GRANT_TYPE);
    const wantsAuthCode = requestedGrants.includes('authorization_code');
    // RFC 7591: an omitted method means client_secret_basic.
    const method = client.token_endpoint_auth_method ?? 'client_secret_basic';
    if (client.scope) this.scopes(client.scope.split(' '));

    if (client.redirect_uris.length === 0) {
      if (!wantsDevice || wantsAuthCode || method !== 'none' || (client.response_types && client.response_types.length > 0)) {
        throw new InvalidClientMetadataError('Empty redirect_uris is only allowed for public device-authorization clients.');
      }
      const result: OAuthClientInformationFull = {
        client_id: randomUUID(), client_id_issued_at: Math.floor(this.now() / 1000),
        redirect_uris: [], client_name: clientName, token_endpoint_auth_method: 'none',
        grant_types: [DEVICE_GRANT_TYPE, 'refresh_token'], response_types: [],
      };
      await this.store.set(`oauthClients/${result.client_id}`, result);
      return result;
    }

    // Gemini registers six callbacks (3 hosts x /r and /a); each must still pass the allowlist.
    if (client.redirect_uris.length > 10) throw new InvalidClientMetadataError('Provide 1–10 callback URLs.');
    if (!wantsAuthCode) throw new InvalidClientMetadataError('Callback URLs require authorization_code grant.');
    const protocols = new Set(client.redirect_uris.map((u) => new URL(u).protocol));
    if (protocols.size !== 1) throw new InvalidClientMetadataError('Do not mix http and https callbacks.');
    const providers = client.redirect_uris.map((u) => callbackProvider(u, clientName));
    if (new Set(providers).size !== 1) throw new InvalidClientMetadataError('Do not mix assistant callbacks.');

    const allLoopback = protocols.has('http:');
    if (wantsDevice && (!allLoopback || method !== 'none' || !DEV_AGENT_PROVIDERS.has(providers[0]!))) {
      throw new InvalidClientMetadataError('Device authorization grant is only supported for public native developer agents.');
    }
    const antigravityRemote = providers[0] === 'antigravity' && client.redirect_uris.every((u) => u === ANTIGRAVITY_REMOTE_CALLBACK);
    const cursorCloud = providers[0] === 'cursor' && client.redirect_uris.every((u) => u === CURSOR_CLOUD_CALLBACK);
    const confidential = (CONFIDENTIAL_ALLOWING_PROVIDERS.has(providers[0]!) || antigravityRemote || cursorCloud)
      && (method === 'client_secret_basic' || method === 'client_secret_post');
    if (method !== 'none' && !confidential) throw new InvalidClientMetadataError('Use a public PKCE client (token_endpoint_auth_method=none).');
    const grantTypes = wantsDevice ? ['authorization_code', 'refresh_token', DEVICE_GRANT_TYPE] : ['authorization_code', 'refresh_token'];
    const result: OAuthClientInformationFull = {
      client_id: randomUUID(), client_id_issued_at: Math.floor(this.now() / 1000),
      redirect_uris: client.redirect_uris, client_name: clientName,
      token_endpoint_auth_method: confidential ? method : 'none', grant_types: grantTypes, response_types: ['code'],
    };
    if (!confidential) { await this.store.set(`oauthClients/${result.client_id}`, result); return result; }
    const secret = generateToken();
    await this.store.set(`oauthClients/${result.client_id}`, { ...result, client_secret_hash: hashToken(secret) });
    return { ...result, client_secret: secret, client_secret_expires_at: 0 };
  }
  /** Checks a confidential client's secret before the SDK's token and revocation handlers, which then see the client as
   * public (getClient never returns the hash). Public clients pass unchanged; a confidential client without a valid secret fails. */
  async verifyClientSecret(clientId: unknown, secret: unknown): Promise<void> {
    if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(clientId)) return;
    const stored = await this.store.get<{ client_secret_hash?: string }>(`oauthClients/${clientId}`);
    if (!stored?.client_secret_hash) return;
    if (typeof secret !== 'string' || !TOKEN_RE.test(secret)) throw new InvalidClientError('Invalid client credentials.');
    const a = Buffer.from(hashToken(secret)), b = Buffer.from(stored.client_secret_hash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new InvalidClientError('Invalid client credentials.');
  }
  private scopes(values: string[]): string[] {
    const scopes = [...new Set(values.filter(Boolean))];
    if (scopes.some((s) => !OAUTH_SCOPES.includes(s))) throw new InvalidScopeError('Unknown KROK permission.');
    if (scopes.includes('health:routes:full') && !scopes.includes('health:routes:read')) throw new InvalidScopeError('Full routes also require route-read permission.');
    return scopes;
  }
  /** Providers in `OPTIONAL_RESOURCE_PROVIDERS` and pure device-flow clients may omit the RFC 8707 resource parameter;
   * KROK has one resource, so a missing value means this one. Any explicit value sent must match exactly. */
  private audience(resource: URL | undefined, client?: Pick<OAuthClientInformationFull, 'redirect_uris' | 'client_name' | 'grant_types'>): void {
    if (!resource && client) {
      if (client.redirect_uris.length === 0 && client.grant_types?.includes(DEVICE_GRANT_TYPE)) return;
      if (client.redirect_uris.length > 0 && client.redirect_uris.every((u) => {
        try { return OPTIONAL_RESOURCE_PROVIDERS.has(callbackProvider(u, client.client_name)); } catch { return false; }
      })) return;
    }
    if (resource?.href !== this.resource) throw new InvalidRequestError('resource must match the canonical KROK MCP endpoint.');
  }
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.audience(params.resource, client);
    if (!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)) throw new InvalidRequestError('A valid S256 PKCE challenge is required.');
    // Google's account-linking state is an opaque blob that can exceed 1 KB.
    if ((params.state?.length ?? 0) > 4096) throw new InvalidRequestError('State is too long.');
    const id = generateToken(), csrf = generateToken();
    const pending: Pending = {
      clientId: client.client_id, name: client.client_name ?? 'MCP client',
      provider: callbackProvider(params.redirectUri, client.client_name), redirectUri: params.redirectUri,
      ...(params.state ? { state: params.state } : {}), challenge: params.codeChallenge,
      // An empty scope (`scope=`) means the defaults, like an omitted one.
      resource: this.resource, scopes: this.scopes(params.scopes?.some(Boolean) ? params.scopes : DEFAULT_SCOPES),
      csrfHash: hashToken(csrf), expires: this.now() + REQUEST_MS,
    };
    await this.store.set(`oauthRequests/${hashToken(id)}`, pending);
    res.cookie(CONSENT_COOKIE, csrf, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: REQUEST_MS });
    res.redirect(302, `${this.issuer}connect?request=${id}`);
  }
  private pending(record: Pending | undefined, csrf: string): Pending {
    if (!record || record.used || record.expires <= this.now() || !TOKEN_RE.test(csrf) || !hashesEqual(record.csrfHash, hashToken(csrf))) {
      throw new InvalidGrantError('This connection request expired. Start again in your assistant.');
    }
    return record;
  }
  async describeRequest(id: string, csrf: string) {
    if (!TOKEN_RE.test(id)) throw new InvalidGrantError('Invalid request.');
    const p = this.pending(await this.store.get<Pending>(`oauthRequests/${hashToken(id)}`), csrf);
    return {
      clientName: p.name, provider: p.provider, callbackHost: new URL(p.redirectUri).hostname,
      scopes: p.scopes, isLocalClient: new URL(p.redirectUri).protocol === 'http:', isDeviceFlow: false,
    };
  }
  private async createUserGrant(
    tx: Pick<OAuthTransaction, 'get' | 'set'>,
    uid: string,
    clientId: string,
    provider: Provider,
    requestedScopes: string[],
  ): Promise<{ grantId: string; scopes: string[] }> {
    const user = await tx.get<UserDoc>(`users/${uid}`);
    if (!user || user.deleting) throw new InvalidGrantError('Open KROK on your iPhone and connect Apple Health before authorizing an assistant.');
    if (!this.allowProvider(provider, uid)) {
      throw new InvalidGrantError(`${PROVIDER_DISPLAY_NAME[provider]} access is currently limited to test accounts.`);
    }
    // Access tokens last 15 minutes (or 2 hours for Muse), so every grant must be refreshable. ChatGPT requests only the per-tool
    // health scopes and never offline_access; without a refresh token it showed "Reconnect" after 15 minutes.
    // health:routes:full is still accepted from older clients but grants nothing extra: exact routes need only route read access.
    const scopes = [...new Set([...requestedScopes, 'offline_access'])];
    const grantId = randomUUID(), connectedAt = this.now();
    const grant: Grant = {
      uid, clientId, provider, scopes, generation: user.generation,
      epoch: user.oauthEpochs?.[provider] ?? 0, expires: connectedAt + (isReviewerUid(uid) ? LIMITS.reviewerGrantMs : GRANT_MS), revoked: false,
    };
    tx.set(`users/${uid}/oauthGrants/${grantId}`, grant);
    tx.set(`users/${uid}`, {
      ...user, oauthProfileId: user.oauthProfileId ?? randomUUID(),
      analytics: { ...user.analytics, assistantConnectedAt: user.analytics?.assistantConnectedAt ?? connectedAt },
      connections: { ...user.connections, [provider]: { setUpAt: connectedAt, lastUsedAt: connectedAt } },
    });
    return { grantId, scopes };
  }
  private mintTokenPair(
    tx: Pick<OAuthTransaction, 'set'>,
    uid: string,
    clientId: string,
    grantId: string,
    grant: Grant,
    scopes: string[],
  ): OAuthTokens {
    const now = this.now();
    const accessMs = grant.provider === 'muse' ? MUSE_ACCESS_MS : ACCESS_MS;
    const expires = Math.min(now + accessMs, grant.expires);
    const access = generateToken(), refresh = generateToken();
    tx.set(`oauthCredentials/${hashToken(access)}`, {
      kind: 'access', uid, clientId, grantId, resource: this.resource, scopes, expires,
    } satisfies Credential);
    if (scopes.includes('offline_access')) {
      tx.set(`oauthCredentials/${hashToken(refresh)}`, {
        kind: 'refresh', uid, clientId, grantId, resource: this.resource, scopes, expires: grant.expires,
      } satisfies Credential);
    }
    return {
      access_token: access, token_type: 'Bearer',
      expires_in: Math.max(0, Math.floor((expires - now) / 1000)),
      scope: scopes.join(' '), ...(scopes.includes('offline_access') ? { refresh_token: refresh } : {}),
    };
  }
  async finishConsent(id: string, csrf: string, uid: string | undefined, approve: boolean): Promise<string> {
    if (!TOKEN_RE.test(id)) throw new InvalidGrantError('Invalid request.');
    const path = `oauthRequests/${hashToken(id)}`;
    return this.store.transaction(async (tx) => {
      const p = this.pending(await tx.get<Pending>(path), csrf);
      const redirect = new URL(p.redirectUri);
      if (p.state) redirect.searchParams.set('state', p.state);
      if (!approve) {
        tx.set(path, { ...p, used: true });
        redirect.searchParams.set('error', 'access_denied');
        return redirect.href;
      }
      if (!uid) throw new InvalidGrantError('Sign in first.');
      const { grantId, scopes } = await this.createUserGrant(tx, uid, p.clientId, p.provider, p.scopes);
      const code = generateToken();
      tx.set(`oauthCredentials/${hashToken(code)}`, {
        kind: 'code', uid, grantId, clientId: p.clientId, resource: p.resource, scopes,
        expires: this.now() + 60_000, challenge: p.challenge, redirectUri: p.redirectUri,
      } satisfies Credential);
      tx.set(path, { ...p, used: true });
      redirect.searchParams.set('code', code);
      return redirect.href;
    });
  }
  async startDeviceAuthorization(clientId: string, scopeStr?: string, resourceUrl?: URL) {
    const client = await this.clientsStore.getClient(clientId);
    if (!client || client.token_endpoint_auth_method !== 'none') throw new InvalidClientError('Invalid client credentials.');
    if (!client.grant_types?.includes(DEVICE_GRANT_TYPE)) throw new InvalidRequestError('Client is not registered for device authorization.');
    this.audience(resourceUrl, client);
    const requested = scopeStr?.trim() ? scopeStr.trim().split(/\s+/) : DEFAULT_SCOPES;
    const scopes = this.scopes(requested);
    const provider = deviceProvider(client.client_name);
    const name = client.client_name ?? 'Developer Agent';

    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await this.store.transaction(async (tx) => {
        const normCode = generateUserCode(), userKey = hashToken(normCode);
        if (await tx.get(`oauthDeviceUserCodes/${userKey}`)) return undefined;
        const deviceCode = generateToken(), devKey = hashToken(deviceCode), createdAt = this.now(), expires = createdAt + DEVICE_EXPIRES_MS;
        tx.set(`oauthDeviceCodes/${devKey}`, {
          clientId: client.client_id, name, provider, normCode, resource: this.resource, scopes,
          status: 'pending', createdAt, expires, intervalMs: DEVICE_INTERVAL_MS,
        } satisfies DeviceRequest);
        // Lookup doc intentionally contains no uid so brute-force or stale lookups never leak user identity.
        tx.set(`oauthDeviceUserCodes/${userKey}`, { deviceCodeHash: devKey, expires } satisfies DeviceUserCodeLookup);
        const formatted = formatUserCode(normCode);
        return {
          device_code: deviceCode, user_code: formatted,
          verification_uri: `${this.issuer}connect?device=1`,
          verification_uri_complete: `${this.issuer}connect?device=1&user_code=${formatted}`,
          expires_in: DEVICE_EXPIRES_MS / 1000, interval: DEVICE_INTERVAL_MS / 1000,
        };
      });
      if (result) return result;
    }
    throw new InvalidRequestError('Could not issue a device code. Please try again.');
  }
  async describeDeviceRequest(rawCode: string, existingCsrf?: string) {
    const normCode = normalizeUserCode(rawCode);
    if (!USER_CODE_RE.test(normCode)) throw new InvalidGrantError('This device code is invalid or expired. Start again in your assistant.');
    const userPath = `oauthDeviceUserCodes/${hashToken(normCode)}`;
    return this.store.transaction(async (tx) => {
      const lookup = await tx.get<DeviceUserCodeLookup>(userPath);
      const devPath = lookup ? `oauthDeviceCodes/${lookup.deviceCodeHash}` : '';
      const d = devPath ? await tx.get<DeviceRequest>(devPath) : undefined;
      if (!d || d.status !== 'pending' || d.expires <= this.now()) {
        throw new InvalidGrantError('This device code is invalid or expired. Start again in your assistant.');
      }
      const keepCsrf = !!existingCsrf && TOKEN_RE.test(existingCsrf) && hashesEqual(d.csrfHash, hashToken(existingCsrf));
      const csrf = keepCsrf ? existingCsrf : generateToken();
      if (!keepCsrf) tx.set(devPath, { ...d, csrfHash: hashToken(csrf) });
      return {
        csrf, maxAgeMs: d.expires - this.now(),
        info: {
          clientName: d.name, provider: d.provider, userCode: formatUserCode(normCode),
          scopes: d.scopes, isLocalClient: true, isDeviceFlow: true,
        },
      };
    });
  }
  async finishDeviceConsent(rawCode: string, csrf: string, uid: string | undefined, approve: boolean): Promise<{ approved: boolean }> {
    const normCode = normalizeUserCode(rawCode);
    if (!USER_CODE_RE.test(normCode) || !TOKEN_RE.test(csrf)) {
      throw new InvalidGrantError('This device code is invalid or expired. Start again in your assistant.');
    }
    const userPath = `oauthDeviceUserCodes/${hashToken(normCode)}`;
    return this.store.transaction(async (tx) => {
      const lookup = await tx.get<DeviceUserCodeLookup>(userPath);
      const devPath = lookup ? `oauthDeviceCodes/${lookup.deviceCodeHash}` : '';
      const d = devPath ? await tx.get<DeviceRequest>(devPath) : undefined;
      if (!d || d.status !== 'pending' || d.expires <= this.now() || !hashesEqual(d.csrfHash, hashToken(csrf))) {
        throw new InvalidGrantError('This device code is invalid or expired. Start again in your assistant.');
      }
      const clean = { ...d };
      delete clean.csrfHash;
      if (!approve) {
        tx.set(devPath, { ...clean, status: 'denied' });
        tx.delete(userPath);
        return { approved: false };
      }
      if (!uid) throw new InvalidGrantError('Sign in first.');
      const { grantId, scopes } = await this.createUserGrant(tx, uid, d.clientId, d.provider, d.scopes);
      tx.set(devPath, { ...clean, scopes, status: 'approved', uid, grantId });
      tx.delete(userPath);
      return { approved: true };
    });
  }
  async exchangeDeviceCode(clientId: string, deviceCode: string, resourceUrl?: URL): Promise<DeviceTokenExchangeResult> {
    const client = await this.clientsStore.getClient(clientId);
    if (!client || client.token_endpoint_auth_method !== 'none') {
      return { kind: 'error', status: 401, error: 'invalid_client', error_description: 'Invalid client credentials.' };
    }
    if (!client.grant_types?.includes(DEVICE_GRANT_TYPE)) {
      return { kind: 'error', status: 400, error: 'unauthorized_client', error_description: 'Client is not registered for device authorization.' };
    }
    this.audience(resourceUrl, client);
    if (!TOKEN_RE.test(deviceCode)) {
      return { kind: 'error', status: 400, error: 'invalid_grant', error_description: 'Invalid device code.' };
    }
    const path = `oauthDeviceCodes/${hashToken(deviceCode)}`;
    return this.store.transaction(async (tx): Promise<DeviceTokenExchangeResult> => {
      const d = await tx.get<DeviceRequest>(path);
      const now = this.now();
      if (!d || d.clientId !== client.client_id) {
        return { kind: 'error', status: 400, error: 'invalid_grant', error_description: 'Invalid device code.' };
      }
      if (d.status === 'consumed') {
        return { kind: 'error', status: 400, error: 'invalid_grant', error_description: 'Device code has already been used.' };
      }
      if (d.status === 'denied') {
        return { kind: 'error', status: 400, error: 'access_denied', error_description: 'The user denied access.' };
      }
      if (d.expires <= now) {
        return { kind: 'error', status: 400, error: 'expired_token', error_description: 'The device code has expired. Start again.' };
      }
      if (d.lastPolledAt !== undefined && now - d.lastPolledAt < d.intervalMs) {
        const nextInterval = Math.min(d.intervalMs + 5_000, DEVICE_MAX_INTERVAL_MS);
        tx.set(path, { ...d, lastPolledAt: now, intervalMs: nextInterval });
        return { kind: 'error', status: 400, error: 'slow_down', error_description: 'Polling too quickly.', quiet: true };
      }
      if (d.status === 'pending') {
        tx.set(path, { ...d, lastPolledAt: now });
        return { kind: 'error', status: 400, error: 'authorization_pending', error_description: 'Authorization pending.', quiet: true };
      }
      if (d.status !== 'approved' || !d.uid || !d.grantId) {
        return { kind: 'error', status: 400, error: 'invalid_grant', error_description: 'Invalid device code.' };
      }
      try {
        const { grant } = await this.activeGrant(tx, {
          kind: 'code', uid: d.uid, grantId: d.grantId, clientId: d.clientId, resource: d.resource, scopes: d.scopes, expires: d.expires,
        });
        const tokens = this.mintTokenPair(tx, d.uid, d.clientId, d.grantId, grant, grant.scopes);
        tx.set(path, { ...d, status: 'consumed', lastPolledAt: now });
        return { kind: 'tokens', tokens };
      } catch {
        return { kind: 'error', status: 400, error: 'invalid_grant', error_description: 'KROK access was disconnected. Connect again to authorize access.' };
      }
    });
  }
  private credential(record: Credential | undefined, kind: Credential['kind'], clientId?: string): Credential {
    if (!record || record.kind !== kind || record.expires <= this.now() || (clientId && record.clientId !== clientId)) throw new InvalidGrantError('This credential is expired or invalid. Connect KROK again.');
    return record;
  }
  private async activeGrant(tx: Pick<OAuthTransaction, 'get'>, c: Credential): Promise<{ grant: Grant; user: UserDoc }> {
    const user = await tx.get<UserDoc>(`users/${c.uid}`);
    const grant = await tx.get<Grant>(`users/${c.uid}/oauthGrants/${c.grantId}`);
    if (!user || user.deleting || !grant || grant.revoked || grant.expires <= this.now() || grant.generation !== user.generation || grant.epoch !== (user.oauthEpochs?.[grant.provider] ?? 0)) throw new InvalidGrantError('KROK access was disconnected. Connect again to authorize access.');
    return { grant, user };
  }
  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    if (!TOKEN_RE.test(code)) throw new InvalidGrantError('Invalid code.');
    const c = this.credential(await this.store.get<Credential>(`oauthCredentials/${hashToken(code)}`), 'code', client.client_id);
    if (c.used || !c.challenge) throw new InvalidGrantError('Code has already been used.');
    return c.challenge;
  }
  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    this.audience(resource, client);
    return this.exchange(client, code, 'code', undefined, redirectUri);
  }
  async exchangeRefreshToken(client: OAuthClientInformationFull, token: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    this.audience(resource, client);
    return this.exchange(client, token, 'refresh', scopes);
  }
  private async exchange(client: OAuthClientInformationFull, token: string, kind: 'code' | 'refresh', requested?: string[], redirectUri?: string): Promise<OAuthTokens> {
    if (!TOKEN_RE.test(token)) throw new InvalidGrantError('Invalid credential.');
    const path = `oauthCredentials/${hashToken(token)}`;
    const result = await this.store.transaction(async (tx) => {
      const c = this.credential(await tx.get<Credential>(path), kind, client.client_id);
      const { grant } = await this.activeGrant(tx, c);
      if (c.used) {
        if (kind === 'refresh') tx.set(`users/${c.uid}/oauthGrants/${c.grantId}`, { ...grant, revoked: true });
        return undefined;
      }
      if (kind === 'code' && redirectUri !== c.redirectUri) throw new InvalidGrantError('Callback does not match the authorization request.');
      const scopes = requested ? this.scopes(requested) : c.scopes;
      if (scopes.some((s) => !c.scopes.includes(s))) throw new InvalidScopeError('Refresh cannot add permissions.');
      tx.set(path, { ...c, used: true });
      return this.mintTokenPair(tx, c.uid, c.clientId, c.grantId, grant, scopes);
    });
    if (!result) throw new InvalidGrantError('Credential already used; reconnect KROK.');
    return result;
  }
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      if (!TOKEN_RE.test(token)) throw new InvalidGrantError('Invalid token.');
      const c = this.credential(await this.store.get<Credential>(`oauthCredentials/${hashToken(token)}`), 'access');
      const { grant, user } = await this.activeGrant(this.store, c);
      if (c.resource !== this.resource || c.used) throw new InvalidGrantError('Invalid token audience.');
      return { token, clientId: c.clientId, scopes: c.scopes, resource: new URL(c.resource), expiresAt: c.expires / 1000,
        extra: { uid: c.uid, provider: grant.provider, profileId: user.oauthProfileId } };
    } catch {
      throw new InvalidTokenError('KROK access expired or was disconnected. Reconnect to authorize access.');
    }
  }
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    if (!TOKEN_RE.test(request.token)) return;
    await this.store.transaction(async (tx) => {
      const c = await tx.get<Credential>(`oauthCredentials/${hashToken(request.token)}`);
      if (!c || c.clientId !== client.client_id || c.kind === 'code') return;
      const path = `users/${c.uid}/oauthGrants/${c.grantId}`;
      const grant = await tx.get<Grant>(path);
      if (grant) tx.set(path, { ...grant, revoked: true });
    });
  }
}

export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
