import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AccountError, purgeUserData } from '../../src/account.js';
import { classifySource } from '../../src/strava/classify.js';
import { endpointAllowed, readUpload, StravaClient, untilNextQuarter } from '../../src/strava/client.js';
import {
  APP_RETURN_URL, disconnectStrava, handleStravaCallback, parseSettings, revokeStrava, setStravaSettings, startStravaConnect, stravaOfferedTo, stravaStatus,
} from '../../src/strava/connect.js';
import { answerValidation, handleDeauth, readDeauthEvent, webhookVerifyToken } from '../../src/strava/deauth.js';
import { athleteKeyOf, RECENT_DAYS, RECENT_MAX, stateKey, DEFAULT_SETTINGS } from '../../src/strava/store.js';
import { accessToken, confirmAccess, openTokens, sealTokens, StravaGone } from '../../src/strava/tokens.js';
import { cleanUpDeliveries, decide, MANUAL_DAYS, parseUploadRequest, pollUpload, POLL_BACKOFF_S, relayUpload, type WorkoutFacts } from '../../src/strava/upload.js';
import { readStravaSecret, resetStravaSecretCache } from '../../src/strava/secret.js';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import { FakeCrypter } from '../helpers/finalsurge.js';
import { FakeStrava, MemoryStravaStore } from '../helpers/strava.js';

process.env.HS_LOG = 'off';
const NOW = Date.UTC(2026, 11, 10, 12);
const MIN = 60_000;
const WID = '6F1C2B3A-1111-4222-8333-444455556666';
const WID2 = '7A1C2B3A-1111-4222-8333-444455556666';
const SHARED = JSON.parse(readFileSync(new URL('../../../../shared/strava-sources.json', import.meta.url), 'utf8')) as {
  cases: { name: string; bid: string | null; metadata: Record<string, unknown>; expect: string }[];
};

/** A real FIT file of the default test workout (a 50-minute run, no measurements). */
function fitFile(over: Partial<FitInput> = {}): Buffer {
  return Buffer.from(encodeFit({ sport: 1, subSport: 0, startMs: NOW - 60 * MIN, endMs: NOW - 10 * MIN, tzOffsetS: 0, pauses: [], route: [], hr: [],
    power: [], cadence: [], distance: [], totals: { distanceM: null, kcal: null, ascentM: null, avgHr: null, maxHr: null }, ...over }));
}
const fitGzip = (b = fitFile()) => gzipSync(b).toString('base64');

const workout = (over: Partial<WorkoutFacts> = {}): WorkoutFacts => ({
  id: WID, s: NOW - 60 * MIN, e: NOW - 10 * MIN, actName: 'Running', bid: 'com.bevel.app', metadata: {}, ...over,
});

function setup() {
  const strava = new FakeStrava();
  const store = new MemoryStravaStore();
  const crypter = new FakeCrypter();
  const client = new StravaClient({ clientId: '123', clientSecret: 'shh', fetchImpl: strava.fetch });
  let t = NOW;
  const now = () => t;
  const advance = (ms: number) => { t += ms; };
  store.addUser('u1');
  const workouts = new Map<string, { target: WorkoutFacts; neighbours: WorkoutFacts[] }>();
  workouts.set(WID, { target: workout(), neighbours: [] });
  const polls: { uid: string; workoutId: string; connGen: number; delay: number }[] = [];
  const recorded: { name: string; fields: Record<string, string> }[] = [];
  const userGeneration = async (uid: string) => { const u = store.users.get(uid); return !u || u.deleting ? null : u.generation; };
  const relayDeps = () => ({
    store, crypter, client, now, sleep: async () => undefined, userGeneration,
    lookup: { find: async (_u: string, id: string) => workouts.get(id) ?? null },
    enqueuePoll: async (uid: string, workoutId: string, connGen: number, delay: number) => { polls.push({ uid, workoutId, connGen, delay }); },
    record: async (_uid: string, name: 'strava_handed_over' | 'strava_pre_submit_failed', fields: Record<string, string>) => { recorded.push({ name, fields }); },
  });
  const connect = async () => {
    const issued = strava.issue();
    const sealed = await sealTokens(crypter, 'u1', { accessToken: issued.access_token, refreshToken: issued.refresh_token, expiresAt: NOW + 6 * 3_600_000 });
    return (await store.connect('u1', 1, sealed, NOW - 24 * 60 * MIN))!;
  };
  return { strava, store, crypter, client, now, advance, workouts, polls, recorded, relayDeps, connect, userGeneration };
}

const upload = (connGen = 1, id = WID, fit = fitGzip()) => ({ workoutId: id, connGen, startHint: NOW - 60 * MIN, fitGzip: fit });

describe('Strava source rules (shared with the phone)', () => {
  for (const c of SHARED.cases) {
    it(c.name, () => expect(classifySource(c.bid, c.metadata)).toBe(c.expect));
  }
});

describe('Strava client', () => {
  it('allows only the write, token and upload-status endpoints', () => {
    expect(endpointAllowed('POST', 'https://www.strava.com/oauth/token')).toBe(true);
    expect(endpointAllowed('POST', 'https://www.strava.com/oauth/revoke')).toBe(true);
    expect(endpointAllowed('POST', 'https://www.strava.com/api/v3/uploads')).toBe(true);
    expect(endpointAllowed('POST', 'https://api-v3.strava.com/uploads')).toBe(true);
    expect(endpointAllowed('GET', 'https://www.strava.com/api/v3/uploads/123')).toBe(true);
    for (const [m, u] of [
      ['GET', 'https://www.strava.com/api/v3/athlete'], ['GET', 'https://www.strava.com/api/v3/athlete/activities'],
      ['GET', 'https://www.strava.com/api/v3/activities/1'], ['GET', 'https://www.strava.com/api/v3/activities/1/streams'],
      ['PUT', 'https://www.strava.com/api/v3/activities/1'], ['POST', 'https://www.strava.com/api/v3/activities'],
      ['POST', 'https://evil.example/oauth/token'], ['POST', 'https://www.strava.com.evil.example/oauth/token'],
    ]) expect(endpointAllowed(m!, u!)).toBe(false);
  });

  it('refuses to call anything outside the allowlist', async () => {
    const s = new FakeStrava();
    const c = new StravaClient({ clientId: '1', clientSecret: '2', fetchImpl: s.fetch, apiBase: 'https://www.strava.com/api/v3/athlete' });
    await expect(c.uploadStatus('x', '1')).rejects.toThrow(/not allowed/);
    expect(s.requests).toEqual([]);
  });

  it('reduces upload answers to KROK states, keeping no activity id', () => {
    expect(readUpload({ id_str: '9007199254740993', status: 'Your activity is still being processed.' })).toEqual({ state: 'processing', uploadId: '9007199254740993' });
    expect(readUpload({ id_str: '1', status: 'Your activity is ready.', activity_id: 5 })).toEqual({ state: 'processed' });
    expect(readUpload({ id_str: '1', error: 'a.fit duplicate of activity 5' })).toEqual({ state: 'duplicate' });
    expect(readUpload({ id_str: '1', error: 'Invalid' })).toEqual({ state: 'failed', reason: 'rejected' });
    expect(readUpload({ id_str: '1', status: 'The created activity has been deleted.' })).toEqual({ state: 'failed', reason: 'deleted' });
    expect(() => readUpload({ status: 'Your activity is still being processed.' })).toThrow();
    expect(() => readUpload(null)).toThrow();
  });

  it('asks for activity:write only', () => {
    const c = new StravaClient({ clientId: '1', clientSecret: '' });
    const u = new URL(c.authorizeUrl('https://k.example/strava/callback', 'st'));
    expect(u.origin + u.pathname).toBe('https://www.strava.com/oauth/authorize');
    expect(u.searchParams.get('scope')).toBe('activity:write');
    expect(u.searchParams.get('state')).toBe('st');
  });

  it('waits for the next 15-minute window after a 429', () => {
    expect(untilNextQuarter(Date.UTC(2026, 0, 1, 10, 14, 0))).toBe(61_000);
  });

  it('falls back to the older deauthorize endpoint when revoke is not there', async () => {
    const s = new FakeStrava();
    s.revokeAnswer = 404;
    const c = new StravaClient({ clientId: '1', clientSecret: '2', fetchImpl: s.fetch });
    await c.revoke({ accessToken: 'a', refreshToken: 'r' });
    expect(s.requests).toEqual(['POST /oauth/revoke', 'POST /oauth/deauthorize']);
  });
});

describe('Strava connect', () => {
  const startDeps = (store: MemoryStravaStore, client: StravaClient, cap = 10, hit = true) => ({
    store, client, userGeneration: async (uid: string) => store.users.get(uid)?.generation ?? null, hit: async () => hit,
    redirectUri: 'https://k.example/strava/callback', athleteCap: cap, now: () => NOW,
  });

  it('is offered to testers until switched on, never to the monitor', () => {
    expect(stravaOfferedTo('u1', true, '')).toBe(true);
    expect(stravaOfferedTo('synthetic-1', true, '')).toBe(false);
    expect(stravaOfferedTo('krok-reviewer-directory', false, '')).toBe(false);
    expect(stravaOfferedTo('u1', false, '')).toBe(false);
  });

  it('returns an authorize link and stores a single-use state', async () => {
    const { store, client } = setup();
    const out = await startStravaConnect(startDeps(store, client), 'u1', true);
    expect('url' in out).toBe(true);
    const state = new URL((out as { url: string }).url).searchParams.get('state')!;
    expect(store.states.get(stateKey(state))).toMatchObject({ uid: 'u1', userGen: 1 });
  });

  it('says the pilot is full before sending the athlete to Strava', async () => {
    const { store, client } = setup();
    store.otherConnected = 10;
    expect(await startStravaConnect(startDeps(store, client), 'u1', true)).toEqual({ blocked: 'capacity_full' });
    expect(store.states.size).toBe(0);
  });

  it('lets a connected athlete reconnect even when the pilot is full', async () => {
    const t = setup();
    await t.connect();
    t.store.otherConnected = 9;
    expect('url' in await startStravaConnect(startDeps(t.store, t.client), 'u1', true)).toBe(true);
  });

  it('refuses when not offered or over the attempt limit', async () => {
    const { store, client } = setup();
    await expect(startStravaConnect(startDeps(store, client), 'u1', false)).rejects.toBeInstanceOf(AccountError);
    await expect(startStravaConnect(startDeps(store, client, 10, false), 'u1', true)).rejects.toMatchObject({ code: 'resource-exhausted' });
  });

  async function begin(t: ReturnType<typeof setup>) {
    const out = await startStravaConnect(startDeps(t.store, t.client), 'u1', true) as { url: string };
    return new URL(out.url).searchParams.get('state')!;
  }

  it('stores encrypted tokens on a good callback and drops the athlete profile', async () => {
    const t = setup();
    const state = await begin(t);
    const out = await handleStravaCallback({ store: t.store, client: t.client, crypter: t.crypter, now: () => NOW }, { state, code: 'good-code', scope: 'read,activity:write' });
    expect(out).toEqual({ outcome: 'ok', redirect: `${APP_RETURN_URL}?status=ok` });
    const c = t.store.conns.get('u1')!;
    expect(c.tokens).not.toContain('acc-');
    expect(JSON.stringify(c)).not.toMatch(/Never|Kept|firstname/);
    // Only a one-way hash of the athlete id, to recognise Strava's removal notice.
    expect(c.athleteKey).toBe(athleteKeyOf('42'));
    expect(JSON.stringify(c)).not.toContain(':42');
    expect((await openTokens(t.crypter, 'u1', c.tokens)).accessToken).toMatch(/^acc-/);
    expect(c.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('uses each state once and only before it expires', async () => {
    const t = setup();
    const state = await begin(t);
    const cb = (q: Record<string, unknown>, now = NOW) => handleStravaCallback({ store: t.store, client: t.client, crypter: t.crypter, now: () => now }, q);
    expect((await cb({ state, code: 'good-code', scope: 'activity:write' })).outcome).toBe('ok');
    expect((await cb({ state, code: 'good-code', scope: 'activity:write' })).outcome).toBe('expired');
    const late = await begin(t);
    expect((await cb({ state: late, code: 'good-code', scope: 'activity:write' }, NOW + 11 * MIN)).outcome).toBe('expired');
    expect((await cb({ code: 'good-code' })).outcome).toBe('expired');
  });

  it('reports a cancelled approval', async () => {
    const t = setup();
    const state = await begin(t);
    expect((await handleStravaCallback({ store: t.store, client: t.client, crypter: t.crypter, now: () => NOW }, { state, error: 'access_denied' })).outcome).toBe('cancelled');
    expect(t.store.conns.size).toBe(0);
  });

  it('revokes and refuses when the athlete unticked uploading', async () => {
    const t = setup();
    const state = await begin(t);
    const out = await handleStravaCallback({ store: t.store, client: t.client, crypter: t.crypter, now: () => NOW }, { state, code: 'good-code', scope: 'read' });
    expect(out.outcome).toBe('missing_write_scope');
    expect(t.store.conns.size).toBe(0);
    expect(t.strava.revoked).toHaveLength(1);
  });

  it('revokes when the account was deleted or switched meanwhile', async () => {
    const t = setup();
    const state = await begin(t);
    t.store.users.get('u1')!.generation = 2;
    const out = await handleStravaCallback({ store: t.store, client: t.client, crypter: t.crypter, now: () => NOW }, { state, code: 'good-code', scope: 'activity:write' });
    expect(out.outcome).toBe('error');
    expect(t.store.conns.size).toBe(0);
    expect(t.strava.revoked).toHaveLength(1);
  });

  it('reports a failed code exchange', async () => {
    const t = setup();
    const state = await begin(t);
    expect((await handleStravaCallback({ store: t.store, client: t.client, crypter: t.crypter, now: () => NOW }, { state, code: 'bad', scope: 'activity:write' })).outcome).toBe('error');
  });

  it('validates and stores settings, keeping them over a reconnect', async () => {
    const t = setup();
    expect(() => parseSettings({ mode: 'some' })).toThrow(AccountError);
    expect(() => parseSettings({ types: [1] })).toThrow(AccountError);
    expect(() => parseSettings({ types: ['a\u0000'] })).toThrow(AccountError);
    expect(parseSettings({ mode: 'types', types: ['Running', 'Cycling', 'Running'] })).toEqual({ mode: 'types', types: ['Cycling', 'Running'], krokLine: true });
    expect(parseSettings({ krokLine: false })).toMatchObject({ krokLine: false });
    expect(() => parseSettings({ krokLine: 'no' })).toThrow(AccountError);
    await expect(setStravaSettings(t.store, 'u1', { mode: 'all' })).rejects.toMatchObject({ code: 'failed-precondition' });
    await t.connect();
    const st = await setStravaSettings(t.store, 'u1', { mode: 'types', types: ['Cycling'], skipAppleNative: false });
    expect(st.settings).toEqual({ mode: 'types', types: ['Cycling'], krokLine: true, skipAppleNative: false });
    await t.store.connect('u1', 1, 'x', NOW);
    expect(t.store.conns.get('u1')!.settings.types).toEqual(['Cycling']);
  });

  it('shows status with KROK-owned delivery records only', async () => {
    const t = setup();
    expect(await stravaStatus(t.store, 'u1', true)).toMatchObject({ offered: true, connected: false, recent: [] });
    await t.connect();
    await relayUpload(t.relayDeps(), 'u1', upload());
    const st = await stravaStatus(t.store, 'u1', true);
    expect(st.recent).toEqual([{ workoutId: WID, state: 'processed', reason: null, handedAt: NOW, updatedAt: NOW }]);
  });

  it('tells the phone how far back "Recent workouts" reaches, matching what the server accepts', async () => {
    const t = setup();
    expect(await stravaStatus(t.store, 'u1', true)).toMatchObject({ recentDays: RECENT_DAYS, recentMax: RECENT_MAX });
    await t.connect();
    expect(await stravaStatus(t.store, 'u1', true)).toMatchObject({ recentDays: 365, recentMax: 200 });
    expect(MANUAL_DAYS).toBe(RECENT_DAYS);
  });
});

describe('Strava disconnect and revoke', () => {
  it('queues the revoke before removing the connection', async () => {
    const t = setup();
    await t.connect();
    const queued: string[] = [];
    await disconnectStrava(t.store, 'u1', async (_u, tokens) => { queued.push(tokens); });
    expect(queued).toHaveLength(1);
    expect(t.store.conns.size).toBe(0);
    await revokeStrava({ client: t.client, crypter: t.crypter }, 'u1', queued[0]!);
    expect(t.strava.revoked).toHaveLength(1);
  });

  it('keeps the connection when the revoke cannot be queued', async () => {
    const t = setup();
    await t.connect();
    await expect(disconnectStrava(t.store, 'u1', async () => { throw new Error('queue down'); })).rejects.toMatchObject({ code: 'unavailable' });
    expect(t.store.conns.size).toBe(1);
  });

  it('is a no-op when not connected', async () => {
    const t = setup();
    expect(await disconnectStrava(t.store, 'u1', async () => { throw new Error('never'); })).toEqual({ ok: true });
  });

  it('revokes the newer tokens when a refresh rotated them during the disconnect', async () => {
    const t = setup();
    await t.connect();
    const queued: string[] = [];
    const orig = t.store.disconnect.bind(t.store);
    t.store.disconnect = async (uid) => { t.store.conns.get(uid)!.tokens = 'rotated'; return orig(uid); };
    await disconnectStrava(t.store, 'u1', async (_u, tokens) => { queued.push(tokens); });
    expect(queued).toEqual([expect.any(String), 'rotated']);
  });

  it('retries a revoke Strava could not answer and gives up on refused ones', async () => {
    const t = setup();
    await t.connect();
    const tokens = t.store.conns.get('u1')!.tokens;
    t.strava.revokeAnswer = 500;
    await expect(revokeStrava({ client: t.client, crypter: t.crypter }, 'u1', tokens)).rejects.toMatchObject({ code: 'server' });
    t.strava.revokeAnswer = 200;
    expect(await revokeStrava({ client: t.client, crypter: t.crypter }, 'u1', tokens)).toBe('revoked');
    expect(await revokeStrava({ client: t.client, crypter: t.crypter }, 'u2', tokens)).toBe('gave_up');
  });

  it('runs before account data is deleted', async () => {
    const order: string[] = [];
    const db = new Proxy({}, { get: () => { order.push('db'); throw new Error('stop'); } }) as never;
    await expect(purgeUserData({ db, incoming: {} as never, data: {} as never, deleteAuthUser: async () => undefined, beforeDelete: async () => { order.push('strava'); } }, 'u1')).rejects.toThrow();
    expect(order[0]).toBe('strava');
  });
});

describe('Strava tokens', () => {
  async function expired(t: ReturnType<typeof setup>) {
    const g = await t.connect();
    const tok = await openTokens(t.crypter, 'u1', t.store.conns.get('u1')!.tokens);
    t.store.conns.get('u1')!.tokens = await sealTokens(t.crypter, 'u1', { ...tok, expiresAt: NOW + 60_000 });
    return g;
  }

  it('uses a valid token without refreshing', async () => {
    const t = setup();
    const g = await t.connect();
    expect(await accessToken({ store: t.store, crypter: t.crypter, client: t.client, now: t.now }, g)).toMatch(/^acc-/);
    expect(t.strava.requests).toEqual([]);
  });

  it('refreshes once even when two calls race', async () => {
    const t = setup();
    const g = await expired(t);
    const deps = { store: t.store, crypter: t.crypter, client: t.client, now: t.now, sleep: async () => undefined };
    const [a, b] = await Promise.all([accessToken(deps, g), accessToken(deps, g)]);
    expect(a).toBe(b);
    expect(t.strava.requests.filter((r) => r === 'POST /oauth/token')).toHaveLength(1);
    expect(t.store.conns.get('u1')!.refreshLeaseUntil).toBe(0);
  });

  it('asks the user to reconnect when Strava refuses the refresh token', async () => {
    const t = setup();
    const g = await expired(t);
    t.strava.refreshFails = 'http400';
    await expect(accessToken({ store: t.store, crypter: t.crypter, client: t.client, now: t.now }, g)).rejects.toBeInstanceOf(StravaGone);
    expect(t.store.conns.get('u1')!.status).toBe('reconnect');
  });

  it('frees the lease when Strava is down', async () => {
    const t = setup();
    const g = await expired(t);
    t.strava.refreshFails = 'http500';
    await expect(accessToken({ store: t.store, crypter: t.crypter, client: t.client, now: t.now }, g)).rejects.toMatchObject({ code: 'server' });
    expect(t.store.conns.get('u1')).toMatchObject({ status: 'ok', refreshLeaseUntil: 0 });
  });

  it('revokes fresh tokens when the user disconnected during the refresh', async () => {
    const t = setup();
    const g = await expired(t);
    const save = t.store.saveTokens.bind(t.store);
    t.store.saveTokens = async (gg, tok) => { t.store.conns.delete('u1'); return save(gg, tok); };
    await expect(accessToken({ store: t.store, crypter: t.crypter, client: t.client, now: t.now }, g)).rejects.toBeInstanceOf(StravaGone);
    expect(t.strava.revoked).toHaveLength(1);
  });
});

describe('Strava push rules', () => {
  const conn = { connectedAt: NOW - 24 * 60 * MIN };
  const all = DEFAULT_SETTINGS;
  it('sends a third-party workout and marks indoor ones', () => {
    expect(decide(workout(), [], conn, all)).toEqual({ send: true, indoor: false, source: 'thirdParty' });
    expect(decide(workout({ metadata: { HKIndoorWorkout: 1 } }), [], conn, all)).toMatchObject({ send: true, indoor: true });
  });
  it('never sends Strava copies or manual entries', () => {
    expect(decide(workout({ bid: 'com.strava.stravaride' }), [], conn, all)).toEqual({ send: false, why: 'strava_origin' });
    expect(decide(workout({ bid: 'com.apple.Health' }), [], conn, all)).toEqual({ send: false, why: 'manual_entry' });
  });
  it('sends nothing recorded before connecting', () => {
    expect(decide(workout({ e: conn.connectedAt }), [], conn, all)).toEqual({ send: false, why: 'before_connect' });
  });
  it('lets the person send a past workout of any type, but not one older than a year or from Strava', () => {
    const now = NOW;
    const old = workout({ s: NOW - 10 * 86_400_000, e: NOW - 10 * 86_400_000 + MIN });
    const types = { mode: 'types' as const, types: ['Cycling'], krokLine: true };
    expect(decide(old, [], conn, types)).toEqual({ send: false, why: 'before_connect' });
    expect(decide(old, [], conn, types, { manual: true, now }).send).toBe(true);
    expect(decide(workout({ s: NOW - 300 * 86_400_000, e: NOW - 300 * 86_400_000 + MIN }), [], conn, all, { manual: true, now }).send).toBe(true);
    expect(decide(workout({ s: NOW - 366 * 86_400_000, e: NOW - 366 * 86_400_000 + MIN }), [], conn, all, { manual: true, now })).toEqual({ send: false, why: 'before_connect' });
    expect(decide(workout({ bid: 'com.strava.stravaride' }), [], conn, all, { manual: true, now })).toEqual({ send: false, why: 'strava_origin' });
  });
  it('follows the chosen types', () => {
    expect(decide(workout(), [], conn, { mode: 'types', types: ['Cycling'], krokLine: true })).toEqual({ send: false, why: 'type_not_selected' });
    expect(decide(workout(), [], conn, { mode: 'types', types: ['Running'], krokLine: true }).send).toBe(true);
  });
  it('sends Apple workouts like any other', () => {
    expect(decide(workout({ bid: 'com.apple.health.ABC' }), [], conn, all)).toEqual({ send: true, indoor: false, source: 'appleNative' });
  });
  it('holds unknown sources', () => {
    expect(decide(workout({ bid: null }), [], conn, all)).toEqual({ send: false, why: 'unknown_source' });
  });
  it('skips a session Strava already has from another recording', () => {
    const copy = workout({ id: 'other', bid: 'com.strava.stravaride', s: NOW - 55 * MIN, e: NOW - 12 * MIN });
    expect(decide(workout(), [copy], conn, all)).toEqual({ send: false, why: 'overlaps_strava_copy' });
    const watch = workout({ id: 'w', bid: 'com.apple.health.X', s: NOW - 58 * MIN });
    expect(decide(workout(), [watch], conn, all).send).toBe(true);
    const brief = workout({ id: 'b', bid: 'com.strava.stravaride', s: NOW - 20 * MIN, e: NOW - 15 * MIN + 1 });
    expect(decide(workout(), [{ ...brief, s: NOW - 11 * MIN, e: NOW - 5 * MIN }], conn, all).send).toBe(true);
  });
});

describe('Strava upload relay', () => {
  it('checks the request', () => {
    expect(() => parseUploadRequest({ ...upload(), workoutId: '../x' })).toThrow(AccountError);
    expect(() => parseUploadRequest({ ...upload(), fitGzip: gzipSync(Buffer.from('not a fit file at all')).toString('base64') })).toThrow(/FIT/);
    expect(() => parseUploadRequest({ ...upload(), fitGzip: 'nope' })).toThrow(AccountError);
    expect(() => parseUploadRequest({ ...upload(), manual: 'yes' })).toThrow(AccountError);
    expect(parseUploadRequest({ ...upload(), manual: true }).manual).toBe(true);
    expect(() => parseUploadRequest({ ...upload(), fitGzip: fitGzip(Buffer.concat([fitFile(), Buffer.alloc(9 * 1024 * 1024)])) })).toThrow(AccountError);
    expect(parseUploadRequest({ ...upload(), workoutId: WID.toLowerCase() }).workoutId).toBe(WID);
  });

  it('sends a workout once and records it', async () => {
    const t = setup();
    await t.connect();
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'sent', state: 'processed' });
    expect(t.strava.uploads).toEqual([expect.objectContaining({ externalId: `krok-${WID}`, trainer: false })]);
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'already', state: 'processed' });
    expect(t.strava.uploads).toHaveLength(1);
    const d = t.store.deliveries.get('u1')!.get(WID)!;
    expect(d).toMatchObject({ state: 'processed', handedAt: NOW, upload: null });
    expect(t.recorded).toEqual([{ name: 'strava_handed_over', fields: { latency: 'under_1h' } }]);
  });

  it('Sync again re-sends a workout Strava accepted, and a duplicate answer leaves one copy', async () => {
    const t = setup();
    await t.connect();
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'sent', state: 'processed' });
    // Deleted on Strava: the second send goes through.
    expect(await relayUpload(t.relayDeps(), 'u1', { ...upload(), again: true })).toEqual({ result: 'sent', state: 'processed' });
    expect(t.strava.uploads).toHaveLength(2);
    // Still on Strava: Strava says duplicate and the record says so.
    t.strava.nextUpload = 'duplicate';
    expect(await relayUpload(t.relayDeps(), 'u1', { ...upload(), again: true })).toEqual({ result: 'sent', state: 'duplicate' });
    expect(t.store.deliveries.get('u1')!.get(WID)!).toMatchObject({ state: 'duplicate' });
    // Without "again" it is still never sent twice.
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'already', state: 'duplicate' });
    expect(t.strava.uploads).toHaveLength(3);
    expect(parseUploadRequest({ ...upload(), again: true })).toMatchObject({ again: true, manual: true });
    expect(() => parseUploadRequest({ ...upload(), again: 'yes' })).toThrow(AccountError);
  });

  it('Sync again never re-sends a workout whose delivery is unclear or still in flight', async () => {
    for (const state of ['delivery_unknown', 'posted', 'claimed', 'failed'] as const) {
      const t = setup();
      await t.connect();
      await relayUpload(t.relayDeps(), 'u1', upload());
      Object.assign(t.store.deliveries.get('u1')!.get(WID)!, { state, claimedAt: NOW });
      expect(await relayUpload(t.relayDeps(), 'u1', { ...upload(), again: true })).toEqual({ result: 'already', state });
      expect(t.strava.uploads).toHaveLength(1);
    }
  });

  it('never sends twice when two calls race', async () => {
    const t = setup();
    await t.connect();
    const out = await Promise.all([relayUpload(t.relayDeps(), 'u1', upload()), relayUpload(t.relayDeps(), 'u1', upload())]);
    expect(t.strava.uploads).toHaveLength(1);
    expect(out.map((o) => o.result).sort()).toEqual(['already', 'sent']);
  });

  it('only reads the upload-status and upload endpoints', async () => {
    const t = setup();
    await t.connect();
    t.strava.processingChecks = 2;
    await relayUpload(t.relayDeps(), 'u1', upload());
    expect(t.strava.forbidden).toEqual([]);
    expect(new Set(t.strava.requests)).toEqual(new Set(['POST /api/v3/uploads', `GET /api/v3/uploads/${t.strava.uploads[0]!.id}`]));
  });

  it('waits for the workout to reach the server', async () => {
    const t = setup();
    await t.connect();
    t.workouts.clear();
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toMatchObject({ result: 'retry', why: 'not_synced_yet' });
    expect(t.strava.uploads).toHaveLength(0);
  });

  it('applies the rules from the server copy, whatever the phone thinks', async () => {
    const t = setup();
    await t.connect();
    t.workouts.set(WID, { target: workout({ bid: 'com.strava.stravaride' }), neighbours: [] });
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'skipped', why: 'strava_origin' });
    expect(t.strava.uploads).toHaveLength(0);
    expect(t.store.deliveries.get('u1')?.size ?? 0).toBe(0);
  });

  it('marks indoor workouts as trainer activities', async () => {
    const t = setup();
    await t.connect();
    t.workouts.set(WID, { target: workout({ metadata: { HKIndoorWorkout: true } }), neighbours: [] });
    await relayUpload(t.relayDeps(), 'u1', upload(1, WID, fitGzip(fitFile({ subSport: 1 }))));
    expect(t.strava.uploads[0]!.trainer).toBe(true);
  });

  it('refuses a file that does not describe the synced workout, before anything is claimed or sent', async () => {
    const t = setup();
    await t.connect();
    t.workouts.set(WID, { target: workout({ distM: 10_000 }), neighbours: [] });
    const cases: [Partial<FitInput>, string][] = [
      [{ startMs: NOW - 70 * MIN }, 'start'], [{ endMs: NOW - 5 * MIN }, 'length'], [{ sport: 2 }, 'sport'],
      [{ totals: { distanceM: 9_000, kcal: null, ascentM: null, avgHr: null, maxHr: null } }, 'distance'], [{}, 'no distance'],
    ];
    for (const [over] of cases) expect(await relayUpload(t.relayDeps(), 'u1', upload(1, WID, fitGzip(fitFile(over))))).toEqual({ result: 'skipped', why: 'file_rejected' });
    const broken = fitFile({ totals: { distanceM: 10_000, kcal: null, ascentM: null, avgHr: null, maxHr: null } });
    broken[broken.length - 1] ^= 0xff;
    expect(await relayUpload(t.relayDeps(), 'u1', upload(1, WID, fitGzip(broken)))).toEqual({ result: 'skipped', why: 'file_rejected' });
    expect(t.strava.uploads).toHaveLength(0);
    expect(await t.store.getDelivery('u1', WID)).toBeNull();
    const good = fitFile({ totals: { distanceM: 10_040, kcal: 500, ascentM: 12, avgHr: 150, maxHr: 170 } });
    expect(await relayUpload(t.relayDeps(), 'u1', upload(1, WID, fitGzip(good)))).toMatchObject({ result: 'sent' });
  });

  it('holds workout types the pilot cannot send', async () => {
    const t = setup();
    await t.connect();
    t.workouts.set(WID, { target: workout({ actName: 'Swim Bike Run' }), neighbours: [] });
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'skipped', why: 'unsupported_type' });
    t.workouts.set(WID, { target: workout({ actName: 'Swimming', metadata: { HKIndoorWorkout: 1 } }), neighbours: [] });
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'skipped', why: 'unsupported_type' });
  });

  it('refuses an old connection or a disconnected account', async () => {
    const t = setup();
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'disconnected' });
    await t.connect();
    expect(await relayUpload(t.relayDeps(), 'u1', upload(2))).toEqual({ result: 'disconnected' });
    t.store.conns.get('u1')!.status = 'reconnect';
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'reconnect' });
  });

  it('marks a lost answer as delivery unknown and never re-sends it', async () => {
    const t = setup();
    await t.connect();
    t.strava.nextUpload = 'throw';
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'sent', state: 'delivery_unknown' });
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'already', state: 'delivery_unknown' });
    t.strava.nextUpload = 'http500';
    t.workouts.set(WID2, { target: workout({ id: WID2 }), neighbours: [] });
    expect(await relayUpload(t.relayDeps(), 'u1', upload(1, WID2))).toEqual({ result: 'sent', state: 'delivery_unknown' });
  });

  it('frees the claim when Strava refused before taking the file', async () => {
    const t = setup();
    await t.connect();
    t.strava.nextUpload = 'http429';
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toMatchObject({ result: 'retry', why: 'rate_limited' });
    expect(t.store.deliveries.get('u1')!.has(WID)).toBe(false);
    expect(t.recorded.at(-1)).toEqual({ name: 'strava_pre_submit_failed', fields: { reason: 'rate_limited' } });
    t.strava.nextUpload = 'http401';
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'reconnect' });
    expect(t.store.conns.get('u1')!.status).toBe('reconnect');
    expect(t.store.deliveries.get('u1')!.has(WID)).toBe(false);
  });

  it('records duplicates and refusals', async () => {
    const t = setup();
    await t.connect();
    t.strava.nextUpload = 'duplicate';
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'sent', state: 'duplicate' });
    t.workouts.set(WID2, { target: workout({ id: WID2 }), neighbours: [] });
    t.strava.nextUpload = 'http400';
    expect(await relayUpload(t.relayDeps(), 'u1', upload(1, WID2))).toEqual({ result: 'sent', state: 'failed' });
    expect(t.store.deliveries.get('u1')!.get(WID2)).toMatchObject({ state: 'failed', reason: 'rejected' });
  });

  it('hands a slow upload to a later check, then gives up after about an hour', async () => {
    const t = setup();
    await t.connect();
    t.strava.processingChecks = 100;
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'sent', state: 'posted' });
    const d = t.store.deliveries.get('u1')!.get(WID)!;
    expect(d.upload?.id).toBe(t.strava.uploads[0]!.id);
    expect(t.polls).toEqual([{ uid: 'u1', workoutId: WID, connGen: 1, delay: 15 }]);
    const pollDeps = { ...t.relayDeps(), enqueuePoll: async (u: string, w: string, g: number, delay: number) => { t.polls.push({ uid: u, workoutId: w, connGen: g, delay }); } };
    for (let attempt = 0; attempt < POLL_BACKOFF_S.length; attempt++) await pollUpload(pollDeps, 'u1', WID, 1, attempt);
    expect(t.polls.map((p) => p.delay)).toEqual([15, ...POLL_BACKOFF_S.slice(1)]);
    expect(t.store.deliveries.get('u1')!.get(WID)).toMatchObject({ state: 'delivery_unknown', reason: 'timeout', upload: null });
  });

  it('finishes a slow upload when a later check sees it ready', async () => {
    const t = setup();
    await t.connect();
    t.strava.processingChecks = 4;
    await relayUpload(t.relayDeps(), 'u1', upload());
    await pollUpload(t.relayDeps(), 'u1', WID, 1, 0);
    await pollUpload(t.relayDeps(), 'u1', WID, 1, 1);
    expect(t.store.deliveries.get('u1')!.get(WID)).toMatchObject({ state: 'processed', upload: null });
  });

  it('stops checking after a disconnect', async () => {
    const t = setup();
    await t.connect();
    t.strava.processingChecks = 100;
    await relayUpload(t.relayDeps(), 'u1', upload());
    t.store.conns.delete('u1');
    await pollUpload(t.relayDeps(), 'u1', WID, 1, 0);
    expect(t.store.deliveries.get('u1')!.get(WID)).toMatchObject({ state: 'delivery_unknown' });
  });

  it('cleans up unfinished deliveries and old upload ids', async () => {
    const t = setup();
    const g = await t.connect();
    await t.store.claim(g, WID, NOW - 2 * 86_400_000);
    await t.store.claim(g, WID2, NOW - 2 * 86_400_000);
    await t.store.updateDelivery(g, WID2, { state: 'posted', upload: { id: '5', at: NOW - 2 * 86_400_000 } });
    expect(await cleanUpDeliveries(t.store, t.userGeneration, NOW)).toBe(2);
    const m = t.store.deliveries.get('u1')!;
    expect(m.get(WID)).toMatchObject({ state: 'delivery_unknown' });
    expect(m.get(WID2)).toMatchObject({ state: 'delivery_unknown', upload: null });
  });

  it("forgets Strava's answer after 7 days, keeping only that KROK handed it over", async () => {
    const t = setup();
    await t.connect();
    await relayUpload(t.relayDeps(), 'u1', upload());
    expect(await cleanUpDeliveries(t.store, t.userGeneration, NOW + 6 * 86_400_000)).toBe(0);
    expect(await cleanUpDeliveries(t.store, t.userGeneration, NOW + 7 * 86_400_000)).toBe(1);
    const d = t.store.deliveries.get('u1')!.get(WID)!;
    expect(d).toMatchObject({ state: 'handed', reason: null, upload: null, handedAt: NOW });
    expect(await cleanUpDeliveries(t.store, t.userGeneration, NOW + 30 * 86_400_000)).toBe(0);
  });

  it('names the workout and adds the KROK line, unless the person turned the line off', async () => {
    const t = setup();
    await t.connect();
    await relayUpload(t.relayDeps(), 'u1', upload());
    expect(t.strava.uploads[0]).toMatchObject({ name: 'Run · 50 min', description: expect.stringMatching(/^🐊 Synced with KROK: /) });
    await setStravaSettings(t.store, 'u1', { mode: 'all', krokLine: false });
    t.workouts.set(WID2, { target: workout({ id: WID2 }), neighbours: [] });
    await relayUpload(t.relayDeps(), 'u1', upload(1, WID2));
    expect(t.strava.uploads[1]).toMatchObject({ name: 'Run · 50 min', description: null });
  });

  it('still sends with Strava\'s own title when the history cannot be read', async () => {
    const t = setup();
    await t.connect();
    const deps = { ...t.relayDeps(), lookup: { ...t.relayDeps().lookup, history: async () => { throw new Error('duck'); } } };
    expect(await relayUpload(deps, 'u1', upload())).toEqual({ result: 'sent', state: 'processed' });
    expect(t.strava.uploads[0]).toMatchObject({ name: null, description: null });
  });

  it('sends a past workout (up to a year) only when the person picks it', async () => {
    const t = setup();
    await t.connect();
    const before = workout({ s: NOW - 3 * 86_400_000, e: NOW - 3 * 86_400_000 + 50 * MIN });
    t.workouts.set(WID, { target: before, neighbours: [] });
    const hint = { startHint: before.s, fitGzip: fitGzip(fitFile({ startMs: before.s, endMs: before.e })) };
    expect(await relayUpload(t.relayDeps(), 'u1', { ...upload(), ...hint })).toEqual({ result: 'skipped', why: 'before_connect' });
    expect(t.strava.uploads).toHaveLength(0);
    expect(await relayUpload(t.relayDeps(), 'u1', { ...upload(), ...hint, manual: true })).toMatchObject({ result: 'sent' });
    expect(t.strava.uploads).toHaveLength(1);
  });

  it('turns a claim left by a stopped function into delivery unknown', async () => {
    const t = setup();
    const g = await t.connect();
    await t.store.claim(g, WID, NOW - 11 * MIN);
    expect(await relayUpload(t.relayDeps(), 'u1', upload())).toEqual({ result: 'already', state: 'claimed' });
    const again = await t.store.claim(g, WID, NOW);
    expect(again).toMatchObject({ claimed: false, existing: { state: 'delivery_unknown' } });
    expect(t.strava.uploads).toHaveLength(0);
  });
});

describe('Strava secret', () => {
  it('reads the client secret lazily and caches it', async () => {
    resetStravaSecretCache();
    let calls = 0;
    const f = (async () => { calls++; return new Response(JSON.stringify({ payload: { data: Buffer.from('s3cret\n').toString('base64') } })); }) as typeof fetch;
    expect(await readStravaSecret('p', async () => 't', f, NOW)).toBe('s3cret');
    expect(await readStravaSecret('p', async () => 't', f, NOW + 1000)).toBe('s3cret');
    expect(calls).toBe(1);
    resetStravaSecretCache();
    expect(await readStravaSecret('p', async () => 't', (async () => new Response('', { status: 404 })) as typeof fetch, NOW)).toBeNull();
  });
});

describe('Strava firewall', () => {
  // The AI-facing code must never see Strava state (Strava API Policy §5.3): nothing under mcp/ or query/ may import
  // strava/ or read the integration documents.
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
  }
  it('keeps Strava out of the AI tools', () => {
    const src = new URL('../../src/', import.meta.url).pathname;
    for (const dir of ['mcp', 'query', 'readiness', 'insights']) {
      for (const f of files(join(src, dir))) {
        const text = readFileSync(f, 'utf8');
        expect(text, f).not.toMatch(/from ['"][./]*strava\//);
        expect(text, f).not.toMatch(/integrations['"]?\)?\.doc\(['"]strava|stravaDeliveries/);
      }
    }
  });
});

describe('Strava usage analytics', async () => {
  const { parseProductEvent, recordProductEvent } = await import('../../src/analytics/events.js');
  const { summarizeStrava } = await import('../../src/analytics/strava.js');
  const { stravaCategory } = await import('../../src/analytics/contract.js');

  /** Just enough Firestore for recordProductEvent. */
  function fakeDb(user: Record<string, unknown> | null) {
    const docs = new Map<string, Record<string, unknown>>();
    if (user) docs.set('users/u1', user);
    const ref = (path: string) => ({ path, get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }) });
    let n = 0;
    const db = {
      collection: (c: string) => ({ doc: (id?: string) => ref(`${c}/${id ?? `auto${n++}`}`) }),
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        get: (r: { get: () => Promise<unknown> }) => r.get(),
        set: (r: { path: string }, v: Record<string, unknown>) => { docs.set(r.path, v); },
        update: () => undefined,
      }),
    };
    return { db: db as never, events: () => [...docs].filter(([k]) => k.startsWith('productEvents/')).map(([, v]) => v) };
  }

  it('accepts only allowlisted Strava properties', () => {
    expect(parseProductEvent({ name: 'screen_viewed', screen: 'strava' })).toMatchObject({ screen: 'strava' });
    expect(parseProductEvent({ name: 'strava_connect_started' })).toEqual({ name: 'strava_connect_started' });
    expect(parseProductEvent({ name: 'strava_connect_result', answer: 'capacity_full' })).toMatchObject({ answer: 'capacity_full' });
    expect(parseProductEvent({ name: 'strava_settings_changed', stravaMode: 'types', typesBucket: '2-3' })).toMatchObject({ stravaMode: 'types', typesBucket: '2-3' });
    // App 1.2.3 still sends the removed setting: accepted, not kept.
    expect(parseProductEvent({ name: 'strava_settings_changed', stravaMode: 'all', typesBucket: '0', skipAppleNative: true })).not.toHaveProperty('skipAppleNative');
    expect(parseProductEvent({ name: 'strava_push_decision', decision: 'queued', category: 'run' })).toMatchObject({ decision: 'queued', category: 'run' });
    expect(parseProductEvent({ name: 'strava_new_type_prompt', answer: 'timeout' })).toMatchObject({ answer: 'timeout' });
    expect(parseProductEvent({ name: 'strava_disconnected', reason: 'reconnect_needed' })).toMatchObject({ reason: 'reconnect_needed' });
  });

  it('refuses free text, Strava outcomes, wrong fields and server-only events from the app', () => {
    expect(() => parseProductEvent({ name: 'strava_push_decision', decision: 'processed' })).toThrow(/decision/);
    expect(() => parseProductEvent({ name: 'strava_push_decision', decision: 'queued', category: 'Morning run in Hyde Park' })).toThrow(/category/);
    expect(() => parseProductEvent({ name: 'strava_settings_changed', stravaMode: 'all', typesBucket: '0', skipAppleNative: 'yes' })).toThrow(/skipAppleNative/);
    expect(() => parseProductEvent({ name: 'strava_settings_changed', stravaMode: 'all', typesBucket: '7', skipAppleNative: true })).toThrow(/typesBucket/);
    expect(() => parseProductEvent({ name: 'strava_connect_started', decision: 'queued' })).toThrow(/does not accept decision/);
    expect(() => parseProductEvent({ name: 'app_opened', category: 'run' })).toThrow(/does not accept category/);
    expect(() => parseProductEvent({ name: 'strava_push_decision', decision: 'queued', durationMs: 4 })).toThrow(/only its Strava/);
    expect(() => parseProductEvent({ name: 'strava_push_decision', decision: 'queued', distanceKm: 10 })).toThrow(/unsupported analytics field/);
    expect(() => parseProductEvent({ name: 'strava_handed_over', latency: 'under_5m' })).toThrow(/server only/);
    expect(() => parseProductEvent({ name: 'strava_pre_submit_failed', reason: 'network' })).toThrow(/server only/);
    expect(parseProductEvent({ name: 'strava_handed_over', latency: 'under_5m' }, { server: true })).toMatchObject({ latency: 'under_5m' });
    expect(() => parseProductEvent({ name: 'strava_handed_over', latency: 'fast' }, { server: true })).toThrow(/latency/);
  });

  it('keeps the sport group only for people who opted in to insights', async () => {
    const off = fakeDb({ generation: 1, analytics: {} });
    await recordProductEvent(off.db, 'u1', { name: 'strava_push_decision', decision: 'queued', category: 'run' }, 1_000);
    expect(off.events()[0]).toMatchObject({ name: 'strava_push_decision', decision: 'queued' });
    expect(off.events()[0]).not.toHaveProperty('category');
    const on = fakeDb({ generation: 1, analytics: {}, insights: { on: true, at: 1 } });
    await recordProductEvent(on.db, 'u1', { name: 'strava_push_decision', decision: 'queued', category: 'run' }, 1_000);
    expect(on.events()[0]).toMatchObject({ category: 'run' });
  });

  it('stores every Strava stream event and server events', async () => {
    const f = fakeDb({ generation: 1, analytics: {} });
    await recordProductEvent(f.db, 'u1', { name: 'strava_connect_started' }, 1_000);
    await recordProductEvent(f.db, 'u1', { name: 'strava_connect_started' }, 2_000);
    await recordProductEvent(f.db, 'u1', { name: 'strava_handed_over', latency: 'under_1h' }, 3_000, {}, { server: true });
    expect(f.events().map((e) => e.name)).toEqual(['strava_connect_started', 'strava_connect_started', 'strava_handed_over']);
  });

  it('maps Apple activity names to coarse sport groups', () => {
    expect(stravaCategory('running')).toBe('run');
    expect(stravaCategory('cycling')).toBe('ride');
    expect(stravaCategory('hiking')).toBe('walk_hike');
    expect(stravaCategory('swimming')).toBe('swim');
    expect(stravaCategory('traditionalStrengthTraining')).toBe('strength');
    expect(stravaCategory('yoga')).toBe('other');
  });

  it('summarizes the funnel and withholds groups under 5 people', () => {
    const day = 86_400_000, rows = [] as Parameters<typeof summarizeStrava>[0];
    for (let i = 0; i < 7; i++) {
      const uid = `p${i}`;
      rows.push({ uid, name: 'screen_viewed', screen: 'strava', at: day });
      if (i < 6) rows.push({ uid, name: 'strava_connect_started', at: day });
      if (i < 5) rows.push({ uid, name: 'strava_connect_result', answer: 'ok', at: day });
      if (i === 5) rows.push({ uid, name: 'strava_connect_result', answer: 'capacity_full', at: day });
      if (i < 5) { rows.push({ uid, name: 'strava_handed_over', latency: 'under_5m', at: 2 * day }); rows.push({ uid, name: 'strava_handed_over', latency: 'under_5m', at: 9 * day }); }
      if (i < 5) rows.push({ uid, name: 'strava_push_decision', decision: 'queued', at: 2 * day });
      if (i === 0) rows.push({ uid, name: 'strava_push_decision', decision: 'held_unknown_source', at: 2 * day });
    }
    const out = summarizeStrava(rows, '2026-01-01', '2026-01-14', 14);
    expect(out.funnel).toEqual({ viewedScreen: 7, startedConnect: 6, connected: 5, firstHandover: 5 });
    expect(out.handovers.total).toBe(10);
    expect(out.handovers.perPersonPerWeek).toBe(1);
    expect(out.capacityFull).toBeNull();
    expect(out.connectResults).toEqual({ ok: { people: 5, events: 5 }, capacity_full: { people: null, events: null } });
    expect(out.decisions.queued).toEqual({ people: 5, events: 5 });
    expect(out.decisions.held_unknown_source).toEqual({ people: null, events: null });
    expect(out.notes.join(' ')).toMatch(/Small sample/);
    expect(JSON.stringify({ ...out, notes: [] })).not.toMatch(/processed|duplicate|"p0"/);
  });
});

describe('Strava removal notice (athlete removed KROK on Strava)', () => {
  const KEY = athleteKeyOf('42');
  const event = (over: Record<string, unknown> = {}) => ({ aspect_type: 'update', event_time: 1, object_id: 42, object_type: 'athlete', owner_id: 42, subscription_id: 7, updates: { authorized: 'false' }, ...over });

  it('answers Strava\'s subscription check only with KROK\'s verify token', () => {
    const token = webhookVerifyToken('shh');
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(token).not.toBe(webhookVerifyToken('other'));
    expect(answerValidation({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': 'abc' }, token)).toBe('abc');
    expect(answerValidation({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'abc' }, token)).toBeNull();
    expect(answerValidation({ 'hub.mode': 'unsubscribe', 'hub.verify_token': token, 'hub.challenge': 'abc' }, token)).toBeNull();
    expect(answerValidation({ 'hub.mode': 'subscribe', 'hub.verify_token': token }, token)).toBeNull();
  });

  it('reads only the deauthorization event, as a hashed athlete key', () => {
    expect(readDeauthEvent(event())).toBe(KEY);
    expect(readDeauthEvent(event({ owner_id: '42' }))).toBe(KEY);
    expect(readDeauthEvent(event({ updates: { authorized: 'true' } }))).toBeNull();
    expect(readDeauthEvent(event({ updates: { title: 'x' } }))).toBeNull();
    expect(readDeauthEvent(event({ object_type: 'activity', aspect_type: 'create', updates: {} }))).toBeNull();
    expect(readDeauthEvent(event({ owner_id: 'x', object_id: null }))).toBeNull();
    expect(readDeauthEvent(null)).toBeNull();
    expect(readDeauthEvent([event()])).toBeNull();
  });

  async function connected(t: ReturnType<typeof setup>, athleteKey: string | null = KEY) {
    const issued = t.strava.issue();
    const sealed = await sealTokens(t.crypter, 'u1', { accessToken: issued.access_token, refreshToken: issued.refresh_token, expiresAt: NOW + 6 * 3_600_000 });
    return (await t.store.connect('u1', 1, sealed, NOW - 24 * 60 * MIN, athleteKey))!;
  }
  const deauthDeps = (t: ReturnType<typeof setup>, recorded: string[] = []) => ({
    store: t.store, userGeneration: t.userGeneration,
    tokens: { store: t.store, crypter: t.crypter, client: t.client, now: t.now, sleep: async () => undefined },
    record: async (uid: string, _n: 'strava_disconnected', f: { reason: 'removed_on_strava' }) => { recorded.push(`${uid}:${f.reason}`); },
  });

  it('removes the connection once Strava refuses its tokens, freeing the place', async () => {
    const t = setup();
    await connected(t);
    t.strava.refresh.clear(); // Strava ended KROK's access
    const recorded: string[] = [];
    expect(await handleDeauth(deauthDeps(t, recorded), KEY)).toBe(1);
    expect(t.store.conns.has('u1')).toBe(false);
    expect(await t.store.countConnected()).toBe(0);
    expect(recorded).toEqual(['u1:removed_on_strava']);
    expect(t.strava.revoked).toEqual([]);
    expect(t.strava.forbidden).toEqual([]);
  });

  it('ignores a notice Strava does not back up (the event is not signed)', async () => {
    const t = setup();
    const g = await connected(t);
    expect(await handleDeauth(deauthDeps(t), KEY)).toBe(0);
    const c = t.store.conns.get('u1')!;
    expect(c.status).toBe('ok');
    expect(c.connGen).toBe(g.connGen);
    // The check rotated the tokens; the new ones are stored and still work.
    expect(await accessToken({ store: t.store, crypter: t.crypter, client: t.client, now: t.now }, g)).toMatch(/^acc-/);
  });

  it('does not touch another athlete\'s connection', async () => {
    const t = setup();
    await connected(t, athleteKeyOf('99'));
    t.strava.refresh.clear();
    expect(await handleDeauth(deauthDeps(t), KEY)).toBe(0);
    expect(t.store.conns.has('u1')).toBe(true);
    expect(t.strava.requests).toEqual([]);
  });

  it('checks connections made before athlete keys were kept', async () => {
    const t = setup();
    await connected(t, null);
    t.strava.refresh.clear();
    expect(await handleDeauth(deauthDeps(t), KEY)).toBe(1);
    expect(t.store.conns.has('u1')).toBe(false);
  });

  it('removes a connection already waiting for a reconnect without asking Strava', async () => {
    const t = setup();
    const g = await connected(t);
    await t.store.setStatus(g, 'reconnect');
    expect(await handleDeauth(deauthDeps(t), KEY)).toBe(1);
    expect(t.strava.requests).toEqual([]);
  });

  it('retries later when Strava is down, and keeps the connection', async () => {
    const t = setup();
    await connected(t);
    t.strava.refreshFails = 'http500';
    await expect(handleDeauth(deauthDeps(t), KEY)).rejects.toMatchObject({ code: 'server' });
    expect(t.store.conns.get('u1')!.refreshLeaseUntil).toBe(0);
    expect(t.store.conns.get('u1')!.status).toBe('ok');
  });

  it('never removes a newer connection made during the check', async () => {
    const t = setup();
    const g = await connected(t);
    expect(await confirmAccess({ store: t.store, crypter: t.crypter, client: t.client, now: t.now }, { ...g, connGen: g.connGen + 1 })).toBe('gone');
    expect(await t.store.removeIf('u1', g.connGen + 1)).toBe(false);
    expect(t.store.conns.has('u1')).toBe(true);
  });
});
