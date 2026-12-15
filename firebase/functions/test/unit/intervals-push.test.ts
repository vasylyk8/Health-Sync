import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { IntervalsClient } from '../../src/intervals/client.js';
import { intervalsBeforeDelete, intervalsStatus, setIntervalsSettings, SCOPE } from '../../src/intervals/connect.js';
import { canReadPlan, canSend, claimable, type IcuDelivery } from '../../src/intervals/store.js';
import { revokeIntervalsToken, syncIntervalsUser } from '../../src/intervals/sync.js';
import { alreadyThere, decideIcu, parseSendSettings, relayIntervalsUpload, tzOffsetMs } from '../../src/intervals/upload.js';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import { decide, type WorkoutFacts } from '../../src/strava/upload.js';
import { FakeCrypter, MemoryPlanStore } from '../helpers/finalsurge.js';
import { FakeIntervals, MemoryIntervalsStore } from '../helpers/intervals.js';

process.env.HS_LOG = 'off';
const NOW = Date.UTC(2026, 11, 10, 12);
const MIN = 60_000;
const DAY = 86_400_000;
const UID = 'user1';
const WID = '6F1C2B3A-1111-4222-8333-444455556666';
const WID2 = '7A1C2B3A-1111-4222-8333-444455556666';

function fitFile(over: Partial<FitInput> = {}): Buffer {
  return Buffer.from(encodeFit({ sport: 1, subSport: 0, startMs: NOW - 60 * MIN, endMs: NOW - 10 * MIN, tzOffsetS: 0, pauses: [], route: [], hr: [],
    power: [], cadence: [], distance: [], totals: { distanceM: null, kcal: null, ascentM: null, avgHr: null, maxHr: null }, ...over }));
}
const workout = (over: Partial<WorkoutFacts> = {}): WorkoutFacts => ({ id: WID, s: NOW - 60 * MIN, e: NOW - 10 * MIN, actName: 'Running', bid: 'com.apple.health.ABC', metadata: {}, tz: 'UTC', ...over });

function world(scope = ['CALENDAR:READ', 'ACTIVITY:WRITE']) {
  const fs = new MemoryPlanStore();
  fs.addUser(UID);
  const store = new MemoryIntervalsStore(fs);
  const api = new FakeIntervals();
  const crypter = new FakeCrypter();
  let t = NOW;
  const workouts = new Map<string, { target: WorkoutFacts; neighbours: WorkoutFacts[] }>([[WID, { target: workout(), neighbours: [] }]]);
  const deps = () => ({ store, crypter, client: new IntervalsClient(api.fetch, 'https://intervals.test'), now: () => t,
    lookup: { find: async (_u: string, id: string) => workouts.get(id) ?? null } });
  const connect = async (at = NOW - DAY) => (await store.connect(UID, { token: await crypter.encrypt(UID, api.token), athleteId: api.athleteId, scope }, at))!;
  return { fs, store, api, crypter, workouts, deps, connect, setNow: (v: number) => { t = v; } };
}
const send = (over: Record<string, unknown> = {}) => ({ workoutId: WID, connVersion: 1, startHint: NOW - 60 * MIN, fitGzip: gzipSync(fitFile()).toString('base64'), ...over });

describe('Intervals.icu sign-in scopes', () => {
  it('asks for the plan and for sending, and tells the two apart', () => {
    expect(SCOPE).toBe('CALENDAR:READ,ACTIVITY:WRITE');
    expect([canReadPlan({ scope: ['CALENDAR:READ'] }), canSend({ scope: ['CALENDAR:READ'] })]).toEqual([true, false]);
    expect([canReadPlan({ scope: ['ACTIVITY:WRITE'] }), canSend({ scope: ['activity:write'] })]).toEqual([false, true]);
    expect(canReadPlan({ scope: ['CALENDAR:WRITE'] })).toBe(true);
  });

  it('a sending-only connection reads no plan and is not left "syncing"', async () => {
    const w = world(['ACTIVITY:WRITE']);
    await w.connect();
    const r = await syncIntervalsUser({ ...w.deps(), sleep: async () => undefined }, UID);
    expect(r.outcome).toBe('skipped');
    expect(w.api.calls).toEqual([]);
    expect(await intervalsStatus(w.store, UID, true)).toMatchObject({ status: 'ok', canReadPlan: false, canSend: true, connVersion: 1, send: { mode: 'all', types: [] }, recent: [] });
  });
});

describe('Intervals.icu send rules', () => {
  const conn = { connectedAt: NOW - DAY };
  const all = { mode: 'all' as const, types: [] };
  it('sends Apple Watch and other apps\' workouts, never Strava\'s own copies or manual entries', () => {
    expect(decideIcu(workout(), conn, all, { manual: false, now: NOW })).toEqual({ send: true, indoor: false });
    expect(decideIcu(workout({ bid: 'com.strava.stravaride' }), conn, all, { manual: true, now: NOW })).toEqual({ send: false, why: 'strava_origin' });
    expect(decideIcu(workout({ metadata: { HKWasUserEntered: 1 } }), conn, all, { manual: true, now: NOW })).toEqual({ send: false, why: 'manual_entry' });
  });

  it('automatic sends: only after connecting and only the ticked types; by hand: the past year', () => {
    expect(decideIcu(workout({ e: NOW - 2 * DAY }), conn, all, { manual: false, now: NOW })).toEqual({ send: false, why: 'before_connect' });
    expect(decideIcu(workout(), conn, { mode: 'types', types: ['Cycling'] }, { manual: false, now: NOW })).toEqual({ send: false, why: 'type_not_selected' });
    expect(decideIcu(workout({ e: NOW - 2 * DAY }), conn, { mode: 'types', types: ['Cycling'] }, { manual: true, now: NOW })).toMatchObject({ send: true });
    expect(decideIcu(workout({ s: NOW - 400 * DAY, e: NOW - 399 * DAY }), conn, all, { manual: true, now: NOW })).toEqual({ send: false, why: 'too_old' });
  });

  it('a Strava copy beside the Watch recording does not stop the Watch recording going to Intervals.icu', () => {
    // Strava's own rule skips the original when Strava already has a copy; Intervals.icu decides from its own activities.
    const neighbour = workout({ id: WID2, bid: 'com.strava.stravaride' });
    expect(decide(workout(), [neighbour], conn as never, { mode: 'all', types: [], krokLine: true }, { manual: false, now: NOW })).toMatchObject({ send: false });
    expect(decideIcu(workout(), conn, all, { manual: false, now: NOW })).toMatchObject({ send: true });
  });

  it('validates settings like Strava\'s', () => {
    expect(parseSendSettings({ mode: 'types', types: ['Running', 'Cycling', 'Running'] })).toEqual({ mode: 'types', types: ['Cycling', 'Running'] });
    expect(() => parseSendSettings({ mode: 'some' })).toThrow();
    expect(() => parseSendSettings({ mode: 'types', types: ['a\u0000'] })).toThrow();
  });
});

describe('Intervals.icu duplicate check', () => {
  const t = workout();
  it('finds the same session from the watch, a Strava placeholder or KROK earlier', () => {
    expect(alreadyThere(t, [{ startMs: t.s + 2 * MIN, startLocal: null, elapsedS: 50 * 60, externalId: null }])).toBe(true);
    expect(alreadyThere(t, [{ startMs: null, startLocal: '2026-12-10T11:01:00', elapsedS: null, externalId: null }])).toBe(true);
    expect(alreadyThere(t, [{ startMs: null, startLocal: null, elapsedS: null, externalId: `krok-${WID.toLowerCase()}` }])).toBe(true);
  });
  it('does not mistake a different session for it', () => {
    // Same day, after it; a short overlap; a placeholder 10 minutes off.
    expect(alreadyThere(t, [{ startMs: t.e + 30 * MIN, startLocal: null, elapsedS: 3600, externalId: null }])).toBe(false);
    expect(alreadyThere(t, [{ startMs: t.e - 5 * MIN, startLocal: null, elapsedS: 3600, externalId: null }])).toBe(false);
    expect(alreadyThere(t, [{ startMs: t.s + 10 * MIN, startLocal: null, elapsedS: null, externalId: null }])).toBe(false);
    expect(alreadyThere(t, [{ startMs: null, startLocal: null, elapsedS: null, externalId: 'krok-other' }])).toBe(false);
  });
  it('reads local start times in the workout\'s own time zone', () => {
    expect(tzOffsetMs('Europe/Kyiv', NOW)).toBe(2 * 3_600_000);
    const kyiv = workout({ tz: 'Europe/Kyiv' });
    expect(alreadyThere(kyiv, [{ startMs: null, startLocal: '2026-12-10T13:00:30', elapsedS: 3000, externalId: null }])).toBe(true);
    expect(alreadyThere(kyiv, [{ startMs: null, startLocal: '2026-12-10T11:00:30', elapsedS: 3000, externalId: null }])).toBe(false);
  });
});

describe('Intervals.icu upload', () => {
  it('sends a workout once, with KROK\'s external id, and records it', async () => {
    const w = world();
    await w.connect();
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'sent', state: 'processed' });
    expect(w.api.uploads).toHaveLength(1);
    expect(w.api.uploads[0]!.query.get('external_id')).toBe(`krok-${WID}`);
    expect(w.api.calls).toEqual(['GET /api/v1/athlete/0/activities', 'POST /api/v1/athlete/0/activities']);
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'already', state: 'processed' });
    expect(w.api.uploads).toHaveLength(1);
    expect(await w.store.getDelivery(UID, WID)).toMatchObject({ state: 'processed', activityId: 'i1', handedAt: NOW, reason: null });
    expect((await intervalsStatus(w.store, UID, true)).recent).toEqual([{ workoutId: WID, state: 'processed', reason: null, handedAt: NOW, updatedAt: NOW }]);
  });

  it('asks only for the fields the check needs', async () => {
    const w = world();
    await w.connect();
    await relayIntervalsUpload(w.deps(), UID, send());
    expect(w.api.lastQuery?.get('fields')).toBe('id,start_date,start_date_local,elapsed_time,moving_time,external_id');
    expect([w.api.lastQuery?.get('oldest'), w.api.lastQuery?.get('newest')]).toEqual(['2026-12-09', '2026-12-11T23:59:59']);
  });

  it('does not send a session Intervals.icu already has', async () => {
    const w = world();
    await w.connect();
    w.api.activities.push({ id: 'g1', start_date: new Date(NOW - 59 * MIN).toISOString(), start_date_local: '2026-12-10T11:01:00', elapsed_time: 2950, source: 'GARMIN_CONNECT' });
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'sent', state: 'already_there' });
    expect(w.api.uploads).toHaveLength(0);
  });

  it('Sync again re-checks, and an identical file is Intervals.icu\'s duplicate', async () => {
    const w = world();
    await w.connect();
    await relayIntervalsUpload(w.deps(), UID, send());
    // Deleted on Intervals.icu (the activity list is empty again): the identical file comes back as a duplicate.
    expect(await relayIntervalsUpload(w.deps(), UID, send({ again: true }))).toEqual({ result: 'sent', state: 'duplicate' });
    expect(w.api.uploads).toHaveLength(2);
  });

  it('skips what the rules or the file say no to, before anything leaves KROK', async () => {
    const w = world();
    await w.connect();
    w.workouts.set(WID, { target: workout({ bid: 'com.strava.stravaride' }), neighbours: [] });
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'skipped', why: 'strava_origin' });
    w.workouts.set(WID, { target: workout({ e: NOW - 20 * MIN }), neighbours: [] });
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'skipped', why: 'file_rejected' });
    w.workouts.delete(WID);
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toMatchObject({ result: 'retry', why: 'not_synced_yet' });
    expect(w.api.calls).toEqual([]);
  });

  it('refuses without the sending permission, for an old connection, or after disconnecting', async () => {
    const w = world(['CALENDAR:READ']);
    await w.connect();
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'not_allowed' });
    expect(await relayIntervalsUpload(w.deps(), UID, send({ connVersion: 2 }))).toEqual({ result: 'disconnected' });
    await w.store.beginDisconnect(UID, NOW);
    expect(await relayIntervalsUpload(w.deps(), UID, send({ connVersion: 2 }))).toEqual({ result: 'disconnected' });
    expect(w.api.calls).toEqual([]);
  });

  it('revoked access: asks to connect again and sends nothing', async () => {
    const w = world();
    await w.connect();
    w.api.revoked = true;
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'reconnect' });
    expect((await w.store.getConnection(UID))!.status).toBe('reconnect');
    expect(w.api.uploads).toHaveLength(0);
    // Nothing was sent, so no record is left: once reconnected, the workout goes.
    expect(await w.store.getDelivery(UID, WID)).toBeNull();
  });

  it('rate limit: tells the phone when to try again', async () => {
    const w = world();
    await w.connect();
    w.api.failNext.set('/api/v1/athlete/0/activities', { status: 429, headers: { 'Retry-After': '120' } });
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'retry', why: 'rate_limited', afterMs: 120_000 });
    expect(await w.store.getDelivery(UID, WID)).toBeNull();
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'sent', state: 'processed' });
  });

  it('a lost answer is never re-sent blindly: the next try finds the copy that arrived', async () => {
    const w = world();
    await w.connect();
    const real = w.api.fetch;
    w.api.fetch = async (input, init) => {
      if (init?.method === 'POST') {
        await real(input, init);
        w.api.activities.push({ id: 'i1', start_date_local: '2026-12-10T11:00:00', elapsed_time: 3000, external_id: `krok-${WID}` });
        throw new Error('connection reset');
      }
      return real(input, init);
    };
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'sent', state: 'delivery_unknown' });
    w.api.fetch = real;
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'sent', state: 'already_there' });
    expect(w.api.uploads).toHaveLength(1);
  });

  it('a file Intervals.icu refuses is failed, not retried automatically', async () => {
    const w = world();
    await w.connect();
    w.api.fetch = ((orig) => async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      init?.method === 'POST' ? new Response('{"error":"bad file"}', { status: 422 }) : orig(input, init))(w.api.fetch);
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'sent', state: 'failed' });
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'already', state: 'failed' });
  });

  it('one send at a time per workout', async () => {
    const w = world();
    await w.connect();
    const g = (await w.store.current(UID))!.guard;
    await w.store.claimDelivery(g, { workoutId: WID, connVersion: 1, athleteId: w.api.athleteId, state: 'claimed', reason: null, claimedAt: NOW - MIN, handedAt: null, activityId: null, updatedAt: NOW }, new Set(), 10 * MIN);
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toMatchObject({ result: 'retry', why: 'busy' });
    w.setNow(NOW + 15 * MIN);
    expect(await relayIntervalsUpload(w.deps(), UID, send())).toEqual({ result: 'sent', state: 'processed' });
  });
});

describe('Intervals.icu delivery claims', () => {
  const rec = (o: Partial<IcuDelivery>): IcuDelivery => ({ workoutId: WID, connVersion: 1, athleteId: 'i1', state: 'processed', reason: null, claimedAt: NOW, handedAt: NOW, activityId: 'a', updatedAt: NOW, ...o });
  const again = new Set(['processed', 'delivery_unknown'] as const);
  it('claims when there is no record, a record for another athlete, a replaceable state or a stale claim', () => {
    const d = rec({ state: 'claimed', claimedAt: NOW + 20 * MIN });
    expect(claimable(null, d, new Set(), 10 * MIN)).toBe(true);
    expect(claimable(rec({ athleteId: 'i2' }), d, new Set(), 10 * MIN)).toBe(true);
    expect(claimable(rec({}), d, again, 10 * MIN)).toBe(true);
    expect(claimable(rec({}), d, new Set(), 10 * MIN)).toBe(false);
    expect(claimable(rec({ state: 'claimed', claimedAt: NOW + 15 * MIN }), d, again, 10 * MIN)).toBe(false);
    expect(claimable(rec({ state: 'claimed', claimedAt: NOW }), d, new Set(), 10 * MIN)).toBe(true);
  });
});

describe('Intervals.icu send settings', () => {
  it('saves them on the connection and shows them in the status', async () => {
    const w = world();
    await expect(setIntervalsSettings(w.store, UID, { mode: 'all' })).rejects.toMatchObject({ code: 'failed-precondition' });
    await w.connect();
    await setIntervalsSettings(w.store, UID, { mode: 'types', types: ['Running'] });
    expect((await intervalsStatus(w.store, UID, true)).send).toEqual({ mode: 'types', types: ['Running'] });
  });

  it('keeps the choice when the same athlete signs in again, and starts fresh for another athlete', async () => {
    const w = world();
    await w.connect();
    await setIntervalsSettings(w.store, UID, { mode: 'types', types: ['Running'] });
    await w.connect(NOW);
    expect((await intervalsStatus(w.store, UID, true)).send).toEqual({ mode: 'types', types: ['Running'] });
    await w.store.connect(UID, { token: 't2', athleteId: 'i999', scope: ['ACTIVITY:WRITE'] }, NOW);
    expect((await intervalsStatus(w.store, UID, true)).send).toEqual({ mode: 'all', types: [] });
  });
});

describe('Intervals.icu on account deletion', () => {
  it('hands the encrypted token to the revoke before the account\'s data goes', async () => {
    const w = world();
    await w.connect();
    const queued: string[] = [];
    await intervalsBeforeDelete({ store: w.store, enqueueRevokeToken: async (_u, token) => { queued.push(token); } }, UID);
    expect(queued).toHaveLength(1);
    // The purge then removes the connection; the task still revokes with the token it was given.
    w.store.conns.delete(UID);
    expect(await revokeIntervalsToken({ crypter: w.crypter, client: new IntervalsClient(w.api.fetch, 'https://intervals.test') }, UID, queued[0]!, false)).toBe('done');
    expect(w.api.revoked).toBe(true);
  });

  it('stops the deletion (to be retried) when the revoke cannot be queued, and does nothing without a connection', async () => {
    const w = world();
    const none: string[] = [];
    await intervalsBeforeDelete({ store: w.store, enqueueRevokeToken: async (_u, t) => { none.push(t); } }, UID);
    expect(none).toEqual([]);
    await w.connect();
    await expect(intervalsBeforeDelete({ store: w.store, enqueueRevokeToken: async () => { throw new Error('queue down'); } }, UID)).rejects.toThrow('queue down');
  });

  it('retries a failed revoke until the last attempt', async () => {
    const w = world();
    const c = await w.crypter.encrypt(UID, w.api.token);
    const client = new IntervalsClient(async () => new Response('', { status: 503 }), 'https://intervals.test');
    expect(await revokeIntervalsToken({ crypter: w.crypter, client }, UID, c, false)).toBe('retry');
    expect(await revokeIntervalsToken({ crypter: w.crypter, client }, UID, c, true)).toBe('done');
  });
});

describe('Intervals.icu rate use', () => {
  it('reads the daily allowance left from the headers', async () => {
    const w = world();
    await w.connect();
    w.api.headers = { 'X-RateLimit-Limit': '625,5000', 'X-RateLimit-Remaining': '600,1000' };
    const client = new IntervalsClient(w.api.fetch, 'https://intervals.test');
    await client.activitiesAround(w.api.token, '2026-12-09', '2026-12-11');
    expect(client.dailyLeft).toBeCloseTo(0.2);
  });
});
