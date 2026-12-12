import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { APP_STORE_URL, appStoreUrl, createDemandRouter, deviceOf, normalizeEmail, summarizeDemand, type DemandStore } from '../../src/demand/demand.js';

describe('Android demand helpers', () => {
  it('keeps only a coarse device class', () => {
    expect(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iphone');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 15; SM-S921B)')).toBe('android');
    expect(deviceOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('computer');
    expect(deviceOf(undefined)).toBe('computer');
  });
  it('accepts one plausible email and lowercases it', () => {
    expect(normalizeEmail('  Runner@Example.COM ')).toBe('runner@example.com');
    for (const bad of ['', 'nope', 'a@b', 'a b@c.de', 'a@b.c,d@e.fg', 42, null, `${'a'.repeat(250)}@x.com`]) expect(normalizeEmail(bad)).toBeNull();
  });
  it('tags App Store links with the campaign provider token and the button', () => {
    expect(appStoreUrl('connect_qr')).toBe(`${APP_STORE_URL}?pt=127201509&ct=connect_qr&mt=8`);
  });
  it('splits phone choices among new visitors only and keeps existing users apart', () => {
    const at = 1;
    const r = summarizeDemand('2026-12-01', '2026-12-31', {
      attempts: [
        { at, assistant: 'chatgpt', device: 'computer', connected: true },
        { at, assistant: 'chatgpt', device: 'computer', choice: 'iphone', connected: true },
        { at, assistant: 'chatgpt', device: 'computer', choice: 'iphone' },
        { at, assistant: 'chatgpt', device: 'android', choice: 'android', signedUp: true, source: 'samsung' },
        { at, assistant: 'claude', device: 'iphone' },
      ],
      daily: [{ appStore: { connect_qr: 2, home: 1 }, signups: { android_page: 1, connect: 1 }, sources: { garmin: 1 } }],
      newEmails: [{ surface: 'connect', assistant: 'chatgpt' }, { surface: 'android_page', assistant: 'direct' }],
      emailsOnList: 2,
    });
    expect(r.connect_page.outcomes).toEqual({ connected_existing_user: 1, chose_iphone: 2, chose_iphone_then_connected: 1, chose_android: 1, android_email_left: 1, no_action: 1 });
    expect(r.connect_page.android_share_of_phone_choices).toBe(0.333);
    expect(r.connect_page.phone_choices).toBe(3);
    expect(r.connect_page.visits_from_android_phones).toBe(1);
    expect(r.android_list.what_records_their_workouts).toEqual({ samsung: 1, garmin: 1 });
    expect(r.android_list.new_emails_by_page).toEqual({ connect: 1, android_page: 1 });
    expect(r.app_store_redirects).toEqual({ connect_qr: 2, home: 1 });
    expect(r.decision_rule.status).toBe('not yet');
    expect(r.notes.join(' ')).toMatch(/floor, not real Android demand/);
    expect(r.notes.join(' ')).toMatch(/Small sample: 3 phone choices/);
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });
  it('adds website visits by page and device, and App Store taps per homepage visit', () => {
    const r = summarizeDemand('2026-12-01', '2026-12-31', {
      attempts: [],
      daily: [
        { pages: { home_iphone: 6, home_computer: 2, setup_android: 1, junk_iphone: 5 }, copies: { claude_url: 2 }, appStore: { home: 1, home_qr: 1 } },
        { pages: { home_android: 2 }, appStore: { home_bottom: 1, header: 4 } },
      ],
      newEmails: [], emailsOnList: 0,
    });
    expect(r.website.page_visits.home).toEqual({ total: 10, iphone: 6, android: 2, computer: 2 });
    expect(r.website.page_visits.setup).toEqual({ total: 1, iphone: 0, android: 1, computer: 0 });
    expect(r.website.claude_url_copies).toBe(2);
    expect(r.website.home_app_store_taps_per_visit).toBe(0.3);
    expect(r.connect_page.android_share_of_phone_choices).toBeNull();
  });
});

describe('Android demand routes', () => {
  const origin = 'https://krok.test';
  const calls: { op: string; args: unknown[] }[] = [];
  const store = {
    attemptEvent: async (...args: unknown[]) => { calls.push({ op: 'event', args }); return true; },
    signUp: async (...args: unknown[]) => { calls.push({ op: 'signup', args }); },
    countStoreLink: async (...args: unknown[]) => { calls.push({ op: 'store', args }); },
    countPage: async (...args: unknown[]) => { calls.push({ op: 'page', args }); return true; },
    countCopy: async (...args: unknown[]) => { calls.push({ op: 'copy', args }); return true; },
    markConnected: async () => undefined,
  } as unknown as DemandStore;
  let allow = true;
  let server: Server, base: string;
  beforeAll(async () => {
    const app = createDemandRouter(store, { hit: async () => allow }, [origin]);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => server.close());
  const post = (path: string, body: object, headers: Record<string, string> = { Origin: origin }) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('counts the App Store redirect and never fails it', async () => {
    calls.length = 0;
    const r = await fetch(`${base}/go/ios?src=connect_qr`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${APP_STORE_URL}?pt=127201509&ct=connect_qr&mt=8`);
    expect(calls).toEqual([{ op: 'store', args: ['connect_qr'] }]);
    allow = false;
    expect((await fetch(`${base}/go/ios?src=junk`, { redirect: 'manual' })).status).toBe(302);
    allow = true;
  });

  it('accepts page events only from our own pages', async () => {
    calls.length = 0;
    expect((await post('/oauth/demand/event', { request: 'r', kind: 'choice', value: 'android' }, { Origin: 'https://evil.test' })).status).toBe(204);
    expect(calls).toHaveLength(0);
    expect((await post('/oauth/demand/event', { request: 'r', kind: 'choice', value: 'android' })).status).toBe(204);
    expect(calls[0]).toMatchObject({ op: 'event', args: ['r', 'choice', 'android', expect.any(String)] });
  });

  it('counts website visits and copy taps only from our own pages', async () => {
    calls.length = 0;
    expect((await post('/oauth/demand/page', { page: 'home' }, { Origin: 'https://evil.test' })).status).toBe(204);
    expect(calls).toHaveLength(0);
    expect((await post('/oauth/demand/page', { page: 'home' })).status).toBe(204);
    expect((await post('/oauth/demand/page', { action: 'copy', what: 'claude_url' })).status).toBe(204);
    expect(calls).toEqual([{ op: 'page', args: ['home', expect.any(String)] }, { op: 'copy', args: ['claude_url'] }]);
  });

  it('stores real sign-ups and quietly drops bots', async () => {
    calls.length = 0;
    const good = { email: 'Me@Example.com', surface: 'connect', request: 'r', source: 'garmin', website: '', elapsedMs: 5000 };
    expect((await post('/oauth/demand/signup', good)).status).toBe(200);
    expect(calls[0]).toMatchObject({ op: 'signup', args: [{ email: 'me@example.com', surface: 'connect', request: 'r', source: 'garmin' }] });
    expect((await post('/oauth/demand/signup', { ...good, website: 'spam' })).status).toBe(200);
    expect((await post('/oauth/demand/signup', { ...good, elapsedMs: 200 })).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect((await post('/oauth/demand/signup', { ...good, email: 'nope' })).status).toBe(400);
    expect((await post('/oauth/demand/signup', good, { Origin: 'https://evil.test' })).status).toBe(403);
    allow = false;
    expect((await post('/oauth/demand/signup', good)).status).toBe(429);
    allow = true;
  });
});
