import { test, expect, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { build } from 'esbuild';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { KrokOAuth, DEFAULT_SCOPES, DEVICE_GRANT_TYPE } from '../../src/auth/oauth.js';
import { createOAuthRouter } from '../../src/auth/oauth-router.js';
import { MemoryOAuthStore } from '../helpers/oauth.js';

let server: Server, base: string, oauth: KrokOAuth;
const demandCalls: { op: string; body: Record<string, unknown> }[] = [];
const store = new MemoryOAuthStore();
const reviewer = 'reviewer@example.test', password = 'Emulator-only-password-123';
const callback = 'https://claude.ai/api/mcp/auth_callback';

test.beforeAll(async () => {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error('Browser tests require the Auth emulator, never a live project.');
  if (!getApps().length) initializeApp({ projectId: 'demo-health-sync' });
  await getAuth().createUser({ uid: 'browser-reviewer', email: reviewer, password });
  await getAuth().setCustomUserClaims('browser-reviewer', { krokReviewer: true });
  await getAuth().createUser({ uid: 'browser-ordinary', email: 'ordinary@example.test', password });
  await store.set('users/browser-ordinary', { generation: 1, connections: {}, createdAt: 1 });
  await store.set('users/browser-reviewer', { generation: 1, connections: {}, createdAt: 1 });
  const bundle = await build({ entryPoints: ['../../web/connect.ts'], bundle: true, write: false, format: 'esm', platform: 'browser',
    plugins: [{ name: 'auth-emulator-only', setup(builder) {
      builder.onResolve({ filter: /functions\/node_modules\/firebase\/auth$/ }, () => ({ path: path.resolve('test/browser/firebase-auth.ts') }));
    } }] });
  const app = express();
  const hosting = JSON.parse(readFileSync('../firebase.json', 'utf8'));
  const policy = hosting.hosting.headers.flatMap((entry: { headers: { key: string; value: string }[] }) => entry.headers)
    .find((header: { key: string }) => header.key === 'Content-Security-Policy').value
    .replace("connect-src 'self'", "connect-src 'self' http://127.0.0.1:9099")
    .replace("frame-src 'self'", "frame-src 'self' http://127.0.0.1:9099");
  app.get('/__/firebase/init.json', (_req, res) => res.json({ apiKey: 'fake-api-key', projectId: 'demo-health-sync', authDomain: 'localhost' }));
  const androidBundle = await build({ entryPoints: ['../../web/android.ts'], bundle: true, write: false, format: 'esm', platform: 'browser' });
  app.get('/connect.js', (_req, res) => res.type('js').send(bundle.outputFiles[0]!.text));
  app.get('/android.js', (_req, res) => res.type('js').send(androidBundle.outputFiles[0]!.text));
  app.get('/android', (_req, res) => res.setHeader('Content-Security-Policy', policy).type('html').send(readFileSync('../hosting/android.html', 'utf8')));
  app.get('/qr-ios.svg', (_req, res) => res.type('svg').send(readFileSync('../hosting/qr-ios.svg', 'utf8')));
  // The demand endpoints are unit- and emulator-tested on the server; here we only capture what the pages send.
  app.post('/oauth/demand/:op', express.json(), (req, res) => {
    demandCalls.push({ op: String(req.params.op), body: req.body as Record<string, unknown> });
    if (req.params.op === 'event') res.status(204).end(); else res.json({ ok: true });
  });
  app.get('/connect', (_req, res) => res.setHeader('Content-Security-Policy', policy).type('html').send(readFileSync('../hosting/connect.html', 'utf8')));
  app.get('/style.css', (_req, res) => res.type('css').send(readFileSync('../hosting/style.css', 'utf8')));
  app.get('/icon.png', (_req, res) => res.type('png').send(readFileSync('../hosting/icon.png')));
  app.use((req, res, next) => router(req, res, next));
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  oauth = new KrokOAuth(store, base);
  const router = createOAuthRouter(oauth, async (token) => {
    const identity = await getAuth().verifyIdToken(token, true);
    return { uid: identity.uid, apple: identity.firebase.sign_in_provider === 'apple.com', reviewer: identity.krokReviewer === true && identity.firebase.sign_in_provider === 'password' };
  }, { hit: async () => true });
});
test.afterAll(async () => { server.close(); await getAuth().deleteUser('browser-reviewer'); await getAuth().deleteUser('browser-ordinary'); });

const registeredClients = new Map<string, string>();
async function begin(page: Page, scopes = DEFAULT_SCOPES, name = 'Claude') {
  const key = `${callback}\n${name}`;
  let client_id = registeredClients.get(key);
  if (!client_id) {
    const register = await page.request.post(`${base}/register`, { data: { redirect_uris: [callback], token_endpoint_auth_method: 'none', client_name: name } });
    expect(register.status()).toBe(201);
    client_id = ((await register.json()) as { client_id: string }).client_id;
    registeredClients.set(key, client_id);
  }
  const params = new URLSearchParams({ client_id, response_type: 'code', redirect_uri: callback, resource: oauth.resource,
    code_challenge: 'A'.repeat(43), code_challenge_method: 'S256', scope: scopes.join(' '), state: 'browser-state' });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
}
async function signIn(page: Page) {
  await page.locator('#reviewer > summary').click();
  await page.getByLabel('Email', { exact: true }).fill(reviewer);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in with test account' }).click();
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeEnabled();
}

test('consent renders safely on mobile, requires sign-in and asks no separate exact-route question', async ({ page }) => {
  await begin(page, [...DEFAULT_SCOPES, 'health:routes:full'], '<img src=x onerror=alert(1)>');
  await expect(page.locator('#client')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Connect KROK to Claude');
  await expect(page.locator('#status')).toContainText('Already use KROK? Sign in with Apple');
  await expect(page.locator('#new-user')).toContainText('Which phone will you use with KROK?');
  await expect(page.locator('#client img')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeDisabled();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.locator('#permissions')).toContainText('hidden unless you ask for them');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/consent-mobile.png', fullPage: true });
});
test('real Firebase reviewer login authorizes only the existing dataset and returns a bound code', async ({ page }) => {
  await begin(page);
  await signIn(page);
  let redirect = '';
  await page.route('https://claude.ai/**', async (route) => { redirect = route.request().url(); await route.fulfill({ body: 'Returned to assistant.' }); });
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect(page).toHaveURL(/claude\.ai/);
  expect(new URL(redirect).searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(new URL(redirect).searchParams.get('state')).toBe('browser-state');
});
test('cancel works without Apple login and preserves state', async ({ page }) => {
  await begin(page);
  await page.route('https://claude.ai/**', (route) => route.fulfill({ body: 'Cancelled.' }));
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(/error=access_denied/);
  expect(new URL(page.url()).searchParams.get('state')).toBe('browser-state');
});
test('failed Apple callback retains retry and cancel without granting access', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('test-apple-redirect-failure', '1'));
  await begin(page);
  await expect(page.locator('#status')).toContainText('Apple sign-in did not complete');
  await expect(page.locator('#status')).not.toContainText('Firebase: Error');
  await expect(page.getByRole('button', { name: 'Sign in with Apple', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeDisabled();
  await page.route('https://claude.ai/**', (route) => route.fulfill({ body: 'Cancelled.' }));
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(/error=access_denied/);
});
test('reviewer can recover from a failed Apple callback using real emulator login', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('test-apple-redirect-failure', '1'));
  await begin(page);
  await expect(page.locator('#status')).toContainText('Apple sign-in did not complete');
  await signIn(page);
  await expect(page.locator('#status')).toContainText('Signed in.');
});
test('real Firebase redirect can load its required Google helper under Hosting CSP', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('firebase:pendingRedirect:fake-api-key:[DEFAULT]', JSON.stringify('true'));
  });
  let requested = false;
  await page.route('https://apis.google.com/**', async (route) => {
    requested = true;
    // Model a helper module timeout, not an Apple login. The real Firebase SDK
    // must first request and execute this external script under the actual CSP.
    await route.fulfill({ contentType: 'text/javascript', body: `
      document.documentElement.dataset.googleHelperLoaded = 'true';
      window.gapi = { load: (_, options) => options.ontimeout() };
      window[new URL(document.currentScript.src).searchParams.get('onload')]();
    ` });
  });
  await begin(page);
  expect(requested).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-google-helper-loaded', 'true');
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeDisabled();
});
test('Hosting CSP still refuses scripts from unrelated origins', async ({ page }) => {
  await begin(page);
  await page.route('https://untrusted.example/**', (route) => route.fulfill({
    contentType: 'text/javascript', body: `document.documentElement.dataset.untrustedScriptLoaded = 'true';`,
  }));
  await page.evaluate(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      if (event.blockedURI.startsWith('https://untrusted.example/')) {
        document.documentElement.dataset.untrustedScriptBlocked = 'true';
      }
    });
    const script = document.createElement('script');
    script.src = 'https://untrusted.example/script.js';
    document.head.append(script);
  });
  await expect(page.locator('html')).toHaveAttribute('data-untrusted-script-blocked', 'true');
  await expect(page.locator('html')).not.toHaveAttribute('data-untrusted-script-loaded', 'true');
});
test('expired browser binding gives actionable recovery and no consent controls', async ({ page }) => {
  await page.goto(`${base}/connect?request=${'Z'.repeat(43)}`);
  await expect(page.locator('#status')).toContainText('Start again');
  await expect(page.locator('#consent')).toBeHidden();
});
test('wrong reviewer password stays signed out with a recoverable error', async ({ page }) => {
  await begin(page);
  await page.locator('#reviewer > summary').click();
  await page.getByLabel('Email', { exact: true }).fill(reviewer);
  await page.getByLabel('Password', { exact: true }).fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in with test account' }).click();
  await expect(page.locator('#status')).toContainText('Test account sign-in failed');
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeDisabled();
});

test('ordinary Firebase password accounts cannot authorize health access without the reviewer claim', async ({ page }) => {
  await begin(page);
  await page.locator('#reviewer > summary').click();
  await page.getByLabel('Email', { exact: true }).fill('ordinary@example.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in with test account' }).click();
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeEnabled();
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect(page.locator('#status')).toContainText('Use Sign in with Apple');
  await expect(page).toHaveURL(/\/connect\?request=/);
});

test('switching accounts signs out and disables authorization', async ({ page }) => {
  await begin(page);
  await signIn(page);
  await page.getByRole('button', { name: 'Use a different account' }).click();
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Sign in with Apple', exact: true })).toBeVisible();
});

test('consent page stays light and within a small mobile viewport when the device is in dark mode', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await begin(page);
  expect(await page.locator('body').evaluate((element) => getComputedStyle(element).backgroundColor)).toBe('rgb(255, 255, 255)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Cancel', exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
  await page.screenshot({ path: 'test-results/consent-dark-small.png', fullPage: true });
});

test('new visitor on a computer picks iPhone: QR code, counted App Store link and sign-in without going back', async ({ page }) => {
  demandCalls.length = 0;
  await begin(page);
  await expect.poll(() => demandCalls.some((c) => c.op === 'event' && c.body.kind === 'view')).toBe(true);
  await expect(page.locator('#iphone-path')).toBeHidden();
  await page.getByRole('button', { name: 'iPhone', exact: true }).click();
  await expect(page.locator('#qr img')).toBeVisible();
  await expect(page.locator('#qr')).toContainText('Scan with your iPhone camera');
  await expect(page.locator('#store-link')).toHaveAttribute('href', '/go/ios?src=connect_link');
  await expect(page.getByRole('button', { name: "I've set up the app – Sign in with Apple" })).toBeVisible();
  await expect(page.locator('#expiry-note')).toContainText('go back to Claude and select Connect again');
  await expect.poll(() => demandCalls.find((c) => c.body.kind === 'choice')?.body).toMatchObject({ kind: 'choice', value: 'iphone' });
  expect(demandCalls.every((c) => typeof c.body.request === 'string' && (c.body.request as string).length === 43)).toBe(true);
  expect(await page.evaluate(() => document.cookie + JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).not.toMatch(/iphone|android|choice/);
  await page.screenshot({ path: 'test-results/connect-new-iphone.png', fullPage: true });
});

test('existing users sign in straight away and never see the new-visitor setup', async ({ page }) => {
  await begin(page);
  await expect(page.locator('#new-user')).toBeVisible();
  await signIn(page);
  await expect(page.locator('#new-user')).toBeHidden();
});

test('Android sign-up on a computer sends the attempt, email and workout source, then confirms', async ({ page }) => {
  demandCalls.length = 0;
  await begin(page);
  await page.getByRole('button', { name: 'Android', exact: true }).click();
  await expect(page.locator('#android-path')).toContainText("We're deciding whether to build it");
  await page.getByText('Garmin', { exact: true }).click();
  await page.getByRole('button', { name: 'Email me if Android launches' }).click();
  await expect(page.locator('.waitlist-message')).toHaveText('Enter a valid email address.');
  await page.getByLabel('Email address').fill('runner@example.com');
  await page.waitForTimeout(1600);
  await page.getByRole('button', { name: 'Email me if Android launches' }).click();
  await expect(page.locator('.waitlist-done')).toHaveText("You're on the list. If KROK launches on Android, we'll email you once.");
  const signup = demandCalls.find((c) => c.op === 'signup')!.body;
  expect(signup).toMatchObject({ email: 'runner@example.com', surface: 'connect', source: 'garmin', website: '' });
  expect(signup.request).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(signup.elapsedMs).toBeGreaterThan(1500);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test.describe('on an iPhone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
  test('skips the phone question and shows the App Store button without a QR code', async ({ page }) => {
    await begin(page);
    await expect(page.locator('#phone-question')).toBeHidden();
    await expect(page.locator('#iphone-path')).toBeVisible();
    await expect(page.locator('#qr')).toBeHidden();
    await expect(page.locator('#store-link')).toHaveAttribute('href', '/go/ios?src=connect_mobile');
    await page.getByRole('button', { name: 'Using Android instead?' }).click();
    await expect(page.locator('#android-path')).toBeVisible();
  });
});

test.describe('on an Android phone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' });
  test('goes straight to the Android sign-up, with a way back to iPhone', async ({ page }) => {
    await begin(page);
    await expect(page.locator('#phone-question')).toBeHidden();
    await expect(page.locator('#android-path')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in with Apple', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Using an iPhone?' }).click();
    await expect(page.locator('#iphone-path')).toBeVisible();
    await page.screenshot({ path: 'test-results/connect-android-phone.png', fullPage: true });
  });
});

test('opening the connect page directly shows setup help but no assistant sign-in', async ({ page }) => {
  await page.goto(`${base}/connect`);
  await expect(page.locator('#status')).toContainText('start in ChatGPT or Claude');
  await expect(page.locator('#new-user')).toBeVisible();
  await page.getByRole('button', { name: 'iPhone', exact: true }).click();
  await expect(page.locator('#set-up-done')).toBeHidden();
  await expect(page.locator('#come-back')).toContainText('start the connection in ChatGPT or Claude');
});

test('the Android page signs people up without a connection attempt', async ({ page }) => {
  demandCalls.length = 0;
  await page.goto(`${base}/android`);
  await page.getByText('Samsung watch', { exact: true }).click();
  await page.getByLabel('Email address').fill('walker@example.com');
  await page.waitForTimeout(1600);
  await page.getByRole('button', { name: 'Email me if Android launches' }).click();
  await expect(page.locator('.waitlist-done')).toBeVisible();
  expect(demandCalls.find((c) => c.op === 'signup')!.body).toMatchObject({ email: 'walker@example.com', surface: 'android_page', source: 'samsung', request: null });
  expect(demandCalls.find((c) => c.op === 'page')!.body).toEqual({ page: 'android' });
  await page.screenshot({ path: 'test-results/android-page.png', fullPage: true });
});

test('Google Antigravity shows Antigravity branding on consent and redirects with code and state', async ({ page }) => {
  const antigravityUri = 'https://antigravity.google/oauth-callback';
  const register = await page.request.post(`${base}/register`, {
    data: { redirect_uris: [antigravityUri], token_endpoint_auth_method: 'none', client_name: 'Google Antigravity' },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: antigravityUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    scope: DEFAULT_SCOPES.join(' '),
    state: 'antigravity-browser-state',
  });
  let redirectedUrl = '';
  await page.route('https://antigravity.google/**', async (route) => {
    redirectedUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('body')).toContainText('Connect KROK to Antigravity');
  await expect(page.locator('body')).toContainText('Allow Antigravity to read your data?');
  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => redirectedUrl).toContain(`${antigravityUri}?`);
  const returned = new URL(redirectedUrl).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe('antigravity-browser-state');
});

test('Muse shows Muse branding on consent and redirects with code and state', async ({ page }) => {
  const museUri = 'https://platform.muse.ai/oauth/credential-test/callback';
  const register = await page.request.post(`${base}/register`, {
    data: {
      redirect_uris: [museUri, 'https://muse.ai/api/hatch/oauth/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: 'health:daily:read health:routes:read health:workouts:read offline_access',
      client_name: 'Muse',
    },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: museUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    scope: 'health:daily:read health:routes:read health:workouts:read offline_access',
    state: 'muse-browser-state',
  });
  let redirectedUrl = '';
  await page.route('https://platform.muse.ai/**', async (route) => {
    redirectedUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('body')).toContainText('Connect KROK to Muse');
  await expect(page.locator('body')).toContainText('Allow Muse to read your data?');
  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => redirectedUrl).toContain(`${museUri}?`);
  const returned = new URL(redirectedUrl).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe('muse-browser-state');
});

test('Perplexity shows Perplexity branding on consent and redirects with code and state', async ({ page }) => {
  const pplxUri = 'https://www.perplexity.ai/rest/connections/oauth_callback';
  const register = await page.request.post(`${base}/register`, {
    data: { redirect_uris: [pplxUri], token_endpoint_auth_method: 'none', client_name: 'Perplexity' },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: pplxUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    scope: DEFAULT_SCOPES.join(' '),
    state: 'perplexity-browser-state',
  });
  let redirectedUrl = '';
  await page.route('https://www.perplexity.ai/**', async (route) => {
    redirectedUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('body')).toContainText('Connect KROK to Perplexity');
  await expect(page.locator('body')).toContainText('Allow Perplexity to read your data?');
  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => redirectedUrl).toContain(`${pplxUri}?`);
  const returned = new URL(redirectedUrl).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe('perplexity-browser-state');
});

test('Grok shows Grok branding on consent and redirects with code and state', async ({ page }) => {
  const grokUri = 'https://grok.com/connectors-oauth-exchange-code/';
  const register = await page.request.post(`${base}/register`, {
    data: { redirect_uris: [grokUri], token_endpoint_auth_method: 'none', client_name: 'Grok' },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: grokUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    scope: DEFAULT_SCOPES.join(' '),
    state: 'grok-browser-state',
  });
  let redirectedUrl = '';
  await page.route('https://grok.com/**', async (route) => {
    redirectedUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('body')).toContainText('Connect KROK to Grok');
  await expect(page.locator('body')).toContainText('Allow Grok to read your data?');
  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => redirectedUrl).toContain(`${grokUri}?`);
  const returned = new URL(redirectedUrl).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe('grok-browser-state');
});

test('Manus shows Manus branding on consent and redirects with code and state', async ({ page }) => {
  const manusUri = 'https://manus.im/api/webhook/mcp/callback';
  const register = await page.request.post(`${base}/register`, {
    data: { redirect_uris: [manusUri], token_endpoint_auth_method: 'none', client_name: 'Manus' },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: manusUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    scope: DEFAULT_SCOPES.join(' '),
    state: 'manus-browser-state',
  });
  let redirectedUrl = '';
  await page.route('https://manus.im/**', async (route) => {
    redirectedUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('body')).toContainText('Connect KROK to Manus');
  await expect(page.locator('body')).toContainText('Allow Manus to read your data?');
  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => redirectedUrl).toContain(`${manusUri}?`);
  const returned = new URL(redirectedUrl).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe('manus-browser-state');
});

test('Notion shows Notion branding on consent and redirects with code and state', async ({ page }) => {
  const notionUri = 'https://app.notion.com/workflows/mcp/oauth/callback';
  const register = await page.request.post(`${base}/register`, {
    data: { redirect_uris: [notionUri], token_endpoint_auth_method: 'none', client_name: 'Notion' },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: notionUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    scope: DEFAULT_SCOPES.join(' '),
    state: 'notion-browser-state',
    nonce: 'n-browser',
    prompt: 'consent',
    notion_user_id: 'nu-1',
  });
  let redirectedUrl = '';
  await page.route('https://app.notion.com/**', async (route) => {
    redirectedUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('body')).toContainText('Connect KROK to Notion');
  await expect(page.locator('body')).toContainText('Allow Notion to read your data?');
  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => redirectedUrl).toContain(`${notionUri}?`);
  const returned = new URL(redirectedUrl).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe('notion-browser-state');
});

test('loopback Codex client shows local-spoofing warning and redirects with code', async ({ page }) => {
  const loopUri = 'http://127.0.0.1:49152/callback';
  const register = await page.request.post(`${base}/register`, {
    data: { redirect_uris: [loopUri], token_endpoint_auth_method: 'none', client_name: 'Codex' },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const params = new URLSearchParams({
    response_type: 'code', client_id, redirect_uri: loopUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256',
    scope: DEFAULT_SCOPES.join(' '), state: 'codex-state',
  });
  let redirectedUrl = '';
  await page.route('http://127.0.0.1:49152/**', async (route) => {
    redirectedUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });
  await page.goto(`${base}/authorize?${params}`);
  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('#local-warning')).toBeVisible();
  await expect(page.locator('#local-warning')).toContainText('Any program on your computer can call itself "Codex"');
  await expect(page.locator('body')).toContainText('Connect KROK to Codex');
  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => redirectedUrl).toContain(`${loopUri}?`);
  const returned = new URL(redirectedUrl).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe('codex-state');
});

test('RFC 8628 device flow enters user code, enforces warning, approves without redirect, and exchanges tokens', async ({ page }) => {
  const register = await page.request.post(`${base}/register`, {
    data: { grant_types: [DEVICE_GRANT_TYPE, 'refresh_token'], token_endpoint_auth_method: 'none', client_name: 'Hermes Agent' },
  });
  expect(register.status()).toBe(201);
  const { client_id } = await register.json() as { client_id: string };
  const started = await page.request.post(`${base}/oauth/device_authorization`, { data: { client_id } });
  expect(started.status()).toBe(200);
  const { device_code, user_code } = await started.json() as { device_code: string; user_code: string };

  await page.goto(`${base}/connect?device=1`);
  await expect(page.locator('#device-entry')).toBeVisible();
  await page.locator('#device-code').fill(user_code);
  await page.locator('#device-continue').click();

  await expect(page.locator('#consent')).toBeVisible();
  await expect(page.locator('#local-warning')).toBeVisible();
  await expect(page.locator('#local-warning')).toContainText(user_code);
  await expect(page.locator('body')).toContainText('Connect KROK to Hermes Agent');

  await signIn(page);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect(page.locator('#status')).toContainText('Authorized. Return to Hermes Agent');
  await expect(page.locator('#consent')).toBeHidden();

  const token = await page.request.post(`${base}/token`, {
    form: { grant_type: DEVICE_GRANT_TYPE, client_id, device_code },
  });
  expect(token.status()).toBe(200);
  const tokens = await token.json() as { access_token: string; refresh_token: string };
  expect(tokens.access_token).toBeTruthy();
  expect(tokens.refresh_token).toBeTruthy();
});


