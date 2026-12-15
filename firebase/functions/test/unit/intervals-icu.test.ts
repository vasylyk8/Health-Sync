import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { IntervalsClient, IntervalsError } from '../../src/intervals/client.js';
import { toIntervalsPlan } from '../../src/intervals/plan.js';
import { ICU_SYNC, dayBeganAt, docKey, prescription, revokeIntervalsUser, syncIntervalsUser } from '../../src/intervals/sync.js';
import { disconnectIntervals, intervalsCallback, intervalsConnectResult, intervalsOfferedTo, intervalsStatus, startIntervalsConnect, stateHash } from '../../src/intervals/connect.js';
import type { PlannedWorkoutDoc } from '../../src/finalsurge/store.js';
import { FinalSurgeClient } from '../../src/finalsurge/client.js';
import { syncUser } from '../../src/finalsurge/sync.js';
import { comparePlanToActual, getPlannedWorkouts } from '../../src/query/plans.js';
import type { QueryDeps } from '../../src/query/context.js';
import { FakeCrypter, FakeFinalSurge, MemoryPlanStore } from '../helpers/finalsurge.js';
import { FakeIntervals, MemoryIntervalsStore, sampleEvents } from '../helpers/intervals.js';
import { makeEnv, upload } from '../helpers/memory.js';

process.env.HS_LOG = 'off';
const NOW = Date.UTC(2026, 11, 10, 12);
const DAY = 86_400_000;
const day = (offset: number, from = NOW) => new Date(from + offset * DAY).toISOString().slice(0, 10);
const UID = 'user1';

function world(now = NOW) {
  const fs = new MemoryPlanStore();
  fs.addUser(UID);
  const store = new MemoryIntervalsStore(fs);
  const api = new FakeIntervals();
  const crypter = new FakeCrypter();
  let t = now;
  const deps = () => ({ store, crypter, client: new IntervalsClient(api.fetch, 'https://intervals.test'), now: () => t, sleep: async () => undefined });
  return { fs, store, api, crypter, deps, setNow: (v: number) => { t = v; } };
}

async function connected(w: ReturnType<typeof world>, now = NOW) {
  await w.store.connect(UID, { token: await w.crypter.encrypt(UID, w.api.token), athleteId: w.api.athleteId, scope: ['CALENDAR:READ'] }, now);
}

const planDoc = (w: ReturnType<typeof world>, id: number) => w.fs.plans.get(UID)!.get(docKey('i100001', id))!;

describe('Intervals.icu plan reader', () => {
  const ev = sampleEvents((n) => day(n));
  const asDoc = (e: Record<string, unknown>, extra: Partial<PlannedWorkoutDoc> = {}): PlannedWorkoutDoc => ({
    key: docKey('i100001', e.id as number), provider: 'intervals', date: String(e.start_date_local).slice(0, 10), listHash: 'h', planHash: 'p',
    rowJson: JSON.stringify(e), stepsJson: null, firstSeenAt: NOW, updatedAt: NOW, history: [], ...extra,
  });

  it('keeps the coach\'s targets and adds Intervals.icu\'s resolved values, labelled', () => {
    const w = toIntervalsPlan(asDoc(ev.km));
    expect(w).toMatchObject({ source: 'intervals_icu', title: 'Km repeats', sport: 'Run', time: null, is_race: false, coach_assigned: true, structure_status: 'structured',
      planned_distance: null, planned_duration_s: null, estimated_totals: { duration_s: 3155, distance_m: 9020, by: 'Intervals.icu' } });
    expect(w.resolved_with).toMatchObject({ lthr_bpm: 167, threshold_pace: '5:00 /km' });
    expect(w.steps[0]).toMatchObject({ intensity: 'warmup', duration: { type: 'time', seconds: 600 }, estimate: { meters: 1550, by: 'Intervals.icu' },
      targets: [{ type: 'pace_relative', low: 75, high: 80, unit: '%pace' }, { type: 'pace', low: '6:15', high: '6:40', unit: 'min/km', resolved_by: 'Intervals.icu', resolved_from: '75-80 %pace' }] });
    const rep = w.steps[1]!;
    expect(rep).toMatchObject({ kind: 'repeat', repeats: 5 });
    // The coach wrote 1 km: distance is the prescription, the 231 s is Intervals.icu's estimate.
    expect(rep.steps![0]).toMatchObject({ duration: { type: 'distance', meters: 1000 }, estimate: { seconds: 231 } });
    expect(rep.steps![1]!.targets).toContainEqual(expect.objectContaining({ type: 'heart_rate', low: 100, high: 117, unit: 'bpm', resolved_by: 'Intervals.icu' }));
  });

  it('reads absolute targets, zones, times, text-only workouts and races', () => {
    const hr = toIntervalsPlan(asDoc(ev.hr));
    expect(hr.time).toBe('07:30');
    expect(hr.coach_assigned).toBe(false);
    expect(hr.steps[0]!.targets).toEqual([{ type: 'heart_rate', low: 120, high: 135, unit: 'bpm', zone: null }]);
    expect(hr.steps[1]!.targets[0]).toMatchObject({ type: 'heart_rate_zone', zone: 3 });
    expect(hr.steps[2]!.targets).toEqual([expect.objectContaining({ type: 'power_relative', low: 50, high: 60, unit: '%ftp' })]);
    const text = toIntervalsPlan(asDoc(ev.text));
    expect(text).toMatchObject({ structure_status: 'text_only', planned_duration_s: 2700, steps: [], notes_hr_target: expect.objectContaining({ low: 130, high: 145 }) });
    const race = toIntervalsPlan(asDoc(ev.race));
    expect(race).toMatchObject({ is_race: true, race_priority: 'A', planned_distance: { meters: 10000 } });
    expect(race.structure_status).toBeUndefined();
  });

  it('flags a step of more than 6 hours (the "400m" means 400 minutes trap)', () => {
    const e = { ...ev.hr, workout_doc: { steps: [{ duration: 24000 }] } };
    expect(toIntervalsPlan(asDoc(e)).steps[0]).toMatchObject({ suspect_duration: true });
  });

  it('uses the version from before the day for comparisons when the coach changed it afterwards', () => {
    const before = { ...ev.text, name: 'Before' };
    const d = asDoc({ ...ev.text, name: 'After' }, { planHash: 'new', preDay: { seenAt: NOW, rowJson: JSON.stringify(before), planHash: 'old' } });
    expect(toIntervalsPlan(d)).toMatchObject({ title: 'After', changed_after_the_day: true });
    expect(toIntervalsPlan(d, true)).toMatchObject({ title: 'Before', changed_after_the_day: true });
    const same = asDoc(ev.text, { planHash: 'p', preDay: { seenAt: NOW, rowJson: '{}', planHash: 'p' } });
    expect(toIntervalsPlan(same).changed_after_the_day).toBeUndefined();
  });

  it('hashes only what the coach prescribed', () => {
    const changedThreshold = { ...ev.km, icu_ctl: 99, workout_doc: { ...ev.km.workout_doc, lthr: 170, threshold_pace: 3.4,
      steps: ev.km.workout_doc.steps.map((s) => ({ ...s, _distance: 1 })) } };
    expect(JSON.stringify(prescription(changedThreshold))).toBe(JSON.stringify(prescription(ev.km)));
    expect(JSON.stringify(prescription({ ...ev.km, name: 'Other' }))).not.toBe(JSON.stringify(prescription(ev.km)));
  });
});

describe('Intervals.icu client', () => {
  it('lists events with the race categories and resolved targets, skipping unreadable ones', async () => {
    const api = new FakeIntervals();
    const ev = sampleEvents((n) => day(n));
    api.events = [ev.km, ev.race, { id: 'bad id!', start_date_local: day(1) + 'T00:00:00', category: 'WORKOUT' }, { id: 5, start_date_local: 'soon', category: 'WORKOUT' }];
    const c = new IntervalsClient(api.fetch, 'https://intervals.test');
    const list = await c.listEvents(api.token, api.athleteId, day(0), day(30));
    expect(list.map((e) => e.id)).toEqual([101, 104]);
    expect(c.skipped).toBe(2);
    expect(api.lastQuery?.get('category')).toBe('WORKOUT,RACE_A,RACE_B,RACE_C');
    expect(api.lastQuery?.get('resolve')).toBe('true');
  });

  it('maps HTTP answers to error codes without leaking the token', async () => {
    const api = new FakeIntervals();
    const c = new IntervalsClient(api.fetch, 'https://intervals.test');
    await expect(c.listEvents('wrong', api.athleteId, day(0), day(1))).rejects.toMatchObject({ code: 'unauthorized' });
    api.failNext.set(`/api/v1/athlete/${api.athleteId}/events`, { status: 429, headers: { 'retry-after': '120' } });
    await expect(c.listEvents(api.token, api.athleteId, day(0), day(1))).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 120_000 });
    api.failNext.set(`/api/v1/athlete/${api.athleteId}/events`, { status: 200, body: '{"not":"a list"}' });
    const err = await c.listEvents(api.token, api.athleteId, day(0), day(1)).catch((e: IntervalsError) => e);
    expect(err).toMatchObject({ code: 'changed' });
    expect(JSON.stringify(err) + String(err)).not.toContain(api.token);
  });
});

describe('Intervals.icu sync', () => {
  it('imports 12 months back and 6 weeks ahead, then keeps it current', async () => {
    const w = world();
    await connected(w);
    const ev = sampleEvents((n) => day(n));
    w.api.events = [ev.km, ev.hr, ev.text, ev.race, { ...base(200, day(-200)) }];
    const r = await syncIntervalsUser(w.deps(), UID);
    expect(r).toMatchObject({ outcome: 'ok', upserts: 5, removed: 0 });
    expect(r.calls).toBe(Math.ceil((ICU_SYNC.initialBackDays + ICU_SYNC.initialAheadDays + 1) / 31));
    const c = await w.store.getConnection(UID);
    expect(c).toMatchObject({ status: 'ok', initialDone: true, planned: 5, readFrom: day(-365), readTo: expect.any(String), failures: 0 });
    const d = planDoc(w, 101);
    expect(d).toMatchObject({ provider: 'intervals', date: day(2), history: [], removedAt: null });
    // Fitness figures and bookkeeping are not stored.
    expect(d.rowJson).not.toContain('icu_ctl');
    // Seen before its day: this is the prescription.
    expect(d.preDay).toMatchObject({ planHash: d.planHash });

    // Routine: 7 days back, 6 weeks ahead; nothing changed, nothing written.
    w.setNow(NOW + 3 * 3_600_000);
    const again = await syncIntervalsUser(w.deps(), UID);
    expect(again).toMatchObject({ outcome: 'ok', upserts: 0, removed: 0, calls: 2 });
  });

  it('keeps coach edits as history, but not threshold or estimate changes', async () => {
    const w = world();
    await connected(w);
    const ev = sampleEvents((n) => day(n));
    w.api.events = [ev.km];
    await syncIntervalsUser(w.deps(), UID);
    // Athlete's threshold changed: resolved targets move, the prescription does not.
    w.api.events = [{ ...ev.km, workout_doc: { ...ev.km.workout_doc, lthr: 172, steps: ev.km.workout_doc.steps.map((s) => ({ ...s, _distance: 1600 })) } }];
    await syncIntervalsUser(w.deps(), UID);
    expect(planDoc(w, 101).history).toHaveLength(0);
    w.api.events = [{ ...ev.km, name: 'Km repeats (shorter)', description: '4x1km' }];
    await syncIntervalsUser(w.deps(), UID);
    expect(planDoc(w, 101).history).toHaveLength(1);
    expect(toIntervalsPlan(planDoc(w, 101))).toMatchObject({ title: 'Km repeats (shorter)', edits_since_first_seen: 1 });
  });

  it('remembers the version from before the day when the coach edits afterwards', async () => {
    const w = world();
    await connected(w);
    const ev = sampleEvents((n) => day(n));
    w.api.events = [ev.km];
    await syncIntervalsUser(w.deps(), UID);
    // Two days later the workout's day has begun; the coach rewrites it.
    w.setNow(NOW + 3 * DAY);
    expect(NOW + 3 * DAY).toBeGreaterThan(dayBeganAt(day(2)));
    w.api.events = [{ ...ev.km, name: 'Rewritten after' }];
    await syncIntervalsUser(w.deps(), UID);
    const d = planDoc(w, 101);
    expect(toIntervalsPlan(d)).toMatchObject({ title: 'Rewritten after', changed_after_the_day: true });
    expect(toIntervalsPlan(d, true).title).toBe('Km repeats');
  });

  it('hides removed events only after a complete listing, and never stores hidden ones', async () => {
    const w = world();
    await connected(w);
    const ev = sampleEvents((n) => day(n));
    w.api.events = [ev.km, ev.hr, { ...ev.text, hide_from_athlete: true }];
    await syncIntervalsUser(w.deps(), UID);
    expect(w.fs.plans.get(UID)!.has(docKey('i100001', 103))).toBe(false);
    // An unreadable event makes the listing incomplete: nothing is marked removed.
    w.api.events = [ev.km, { id: 'x y', start_date_local: day(1) + 'T00:00:00', category: 'WORKOUT' }];
    await syncIntervalsUser(w.deps(), UID);
    expect(planDoc(w, 102).removedAt).toBeNull();
    w.api.events = [ev.km];
    const r = await syncIntervalsUser(w.deps(), UID);
    expect(r.removed).toBe(1);
    expect(planDoc(w, 102).removedAt).toBe(NOW);
    expect((await w.store.getConnection(UID))!.planned).toBe(1);
    // Put back by the coach: shown again.
    w.api.events = [ev.km, ev.hr];
    await syncIntervalsUser(w.deps(), UID);
    expect(planDoc(w, 102).removedAt).toBeNull();
  });

  it('asks to reconnect when Intervals.icu refuses the token, and backs off on other errors', async () => {
    const w = world();
    await connected(w);
    w.api.failNext.set('/api/v1/athlete/i100001/events', { status: 500 });
    expect(await syncIntervalsUser(w.deps(), UID)).toMatchObject({ outcome: 'error', code: 'unavailable' });
    expect((await w.store.getConnection(UID))).toMatchObject({ status: 'error', failures: 1, notBefore: NOW + 3_600_000 });
    w.setNow(NOW + 2 * 3_600_000);
    w.api.revoked = true;
    expect(await syncIntervalsUser(w.deps(), UID)).toMatchObject({ outcome: 'reconnect', code: 'unauthorized' });
    expect((await w.store.getConnection(UID))!.status).toBe('reconnect');
    expect(await w.store.dueConnections(NOW + 30 * DAY, 10)).toEqual([]);
  });

  it('reads back to the last good run after a long gap', async () => {
    const w = world();
    await connected(w);
    await syncIntervalsUser(w.deps(), UID);
    w.setNow(NOW + 40 * DAY);
    const r = await syncIntervalsUser(w.deps(), UID);
    // 41 days back + 42 ahead = 3 calls of 31 days.
    expect(r.calls).toBe(3);
  });

  it('drops a sync that finishes after a disconnect or account deletion', async () => {
    const w = world();
    await connected(w);
    w.api.events = [sampleEvents((n) => day(n)).km];
    w.store.beforeWrite = () => { void w.store.beginDisconnect(UID, NOW); w.store.beforeWrite = undefined; };
    expect((await syncIntervalsUser(w.deps(), UID)).outcome).toBe('discarded');
    expect(w.fs.plans.get(UID)?.size ?? 0).toBe(0);
  });
});

describe('Intervals.icu sign-in', () => {
  const config = { clientId: '42', clientSecret: 'secret', redirectUri: 'https://krok.example/connect/intervals/callback' };
  async function begin(w: ReturnType<typeof world>) {
    const start = await startIntervalsConnect({ store: w.store, config, hit: async () => true, now: () => NOW }, UID, true);
    const url = new URL(start.authorizeUrl);
    const state = url.searchParams.get('state')!;
    const verifier = w.store.attempts.get(stateHash(state))!.verifier;
    return { start, url, state, verifier };
  }
  const cb = (w: ReturnType<typeof world>, enq: string[] = [], now = NOW) => ({
    store: w.store, crypter: w.crypter, client: new IntervalsClient(w.api.fetch, 'https://intervals.test'), config, enqueueSync: async (u: string) => { enq.push(u); }, now: () => now,
  });

  it('asks to read the calendar and add activities, with PKCE and a single-use state', async () => {
    const w = world();
    const { url, verifier, start } = await begin(w);
    expect(url.origin + url.pathname).toBe('https://intervals.icu/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: '42', scope: 'CALENDAR:READ,ACTIVITY:WRITE', code_challenge_method: 'S256', redirect_uri: config.redirectUri });
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(start.authorizeUrl).not.toContain(verifier);
    await expect(startIntervalsConnect({ store: w.store, config, hit: async () => true }, UID, false)).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('connects, encrypts the token, starts the import and returns to the app with no secret', async () => {
    const w = world();
    const { state, verifier, start } = await begin(w);
    w.api.codes.set('code-1', verifier);
    const enq: string[] = [];
    const target = await intervalsCallback(cb(w, enq), { state, code: 'code-1', scope: 'CALENDAR:READ' });
    expect(target).toBe('krok-connect://intervals?status=ok');
    const c = (await w.store.getConnection(UID))!;
    expect(c).toMatchObject({ athleteId: 'i100001', status: 'syncing' });
    expect(c.token).not.toContain(w.api.token);
    expect(await w.crypter.decrypt(UID, c.token!)).toBe(w.api.token);
    expect(enq).toEqual([UID]);
    expect((await intervalsConnectResult(w.store, UID, { attempt: start.attempt }, true))).toMatchObject({ status: 'ok', intervals: { connected: true } });
    await expect(intervalsConnectResult(w.store, 'someone-else', { attempt: start.attempt }, true)).rejects.toMatchObject({ code: 'not-found' });
    // The verifier is gone once used; a replayed state gets nothing.
    expect(w.store.attempts.get(start.attempt)!.verifier).toBe('');
    expect(await intervalsCallback(cb(w), { state, code: 'code-1' })).toBe('krok-connect://intervals?status=error');
  });

  it('handles a decline, an expired state, a bad code and a wrong scope', async () => {
    const w = world();
    let b = await begin(w);
    expect(await intervalsCallback(cb(w), { state: b.state, error: 'access_denied' })).toBe('krok-connect://intervals?status=denied');
    b = await begin(w);
    expect(await intervalsCallback(cb(w, [], NOW + 11 * 60_000), { state: b.state, code: 'x' })).toBe('krok-connect://intervals?status=error');
    b = await begin(w);
    expect(await intervalsCallback(cb(w), { state: b.state, code: 'not-issued' })).toBe('krok-connect://intervals?status=error');
    b = await begin(w);
    w.api.codes.set('code-2', b.verifier);
    w.api.scope = 'ACTIVITY:READ';
    expect(await intervalsCallback(cb(w), { state: b.state, code: 'code-2' })).toBe('krok-connect://intervals?status=error');
    expect(w.store.attempts.get(stateHash(b.state))!.error).toBe('wrong_scope');
    expect(w.api.revoked).toBe(true);
    expect(await w.store.getConnection(UID)).toBeNull();
  });

  it('accepts a sign-in that allows only one half, and keeps what was granted', async () => {
    const w = world();
    const b = await begin(w);
    w.api.codes.set('code-3', b.verifier);
    w.api.scope = 'ACTIVITY:WRITE';
    expect(await intervalsCallback(cb(w), { state: b.state, code: 'code-3' })).toBe('krok-connect://intervals?status=ok');
    expect(await intervalsStatus(w.store, UID, true)).toMatchObject({ connected: true, canSend: true, canReadPlan: false });
  });

  it('disconnects: hides and deletes the plans at once, then revokes the token', async () => {
    const w = world();
    await connected(w);
    w.api.events = [sampleEvents((n) => day(n)).km];
    await syncIntervalsUser(w.deps(), UID);
    const queued: string[] = [];
    await disconnectIntervals({ store: w.store, enqueueRevoke: async (u) => { queued.push(u); }, now: () => NOW }, UID);
    expect(w.fs.plans.get(UID)!.size).toBe(0);
    expect(await intervalsStatus(w.store, UID, true)).toMatchObject({ connected: false });
    expect(queued).toEqual([UID]);
    expect(await syncIntervalsUser(w.deps(), UID)).toMatchObject({ outcome: 'skipped' });
    expect(await revokeIntervalsUser(w.deps(), UID)).toBe('done');
    expect(w.api.revoked).toBe(true);
    expect(await w.store.getConnection(UID)).toBeNull();
  });

  it('is offered to test accounts only, never to the review account or the monitor', () => {
    const label = createHash('sha256').update('u-test').digest('hex').slice(0, 8);
    expect(intervalsOfferedTo('u-test', false, label)).toBe(true);
    expect(intervalsOfferedTo('u-other', false, label)).toBe(false);
    expect(intervalsOfferedTo('u-other', true, '')).toBe(true);
    expect(intervalsOfferedTo('synthetic-1', true, '')).toBe(false);
  });
});

describe('Final Surge and Intervals.icu side by side', () => {
  it('Final Surge connect, sync and disconnect never touch Intervals.icu plans', async () => {
    const w = world();
    await connected(w);
    w.api.events = [sampleEvents((n) => day(n)).km];
    await syncIntervalsUser(w.deps(), UID);
    const fsApi = new FakeFinalSurge();
    fsApi.workouts = [{ key: 'FS1', date: day(2), title: 'FS run' }];
    const crypter = new FakeCrypter();
    await w.fs.connect(UID, { login: await crypter.encrypt(UID, JSON.stringify({ email: 'a@b.co', password: fsApi.password })), session: null, shareWithAI: true }, NOW);
    expect(planDoc(w, 101)).toBeDefined();
    await syncUser({ store: w.fs, crypter, client: new FinalSurgeClient({ fetchImpl: fsApi.fetch }), now: () => NOW, sleep: async () => undefined }, UID);
    expect(w.fs.plans.get(UID)!.size).toBe(2);
    await w.fs.disconnect(UID);
    expect([...w.fs.plans.get(UID)!.keys()]).toEqual([docKey('i100001', 101)]);
  });

  it('the AI sees both services, labelled, and same-day same-sport plans are not guessed between', async () => {
    const w = world();
    await connected(w);
    const ev = sampleEvents((n) => day(n, NOW - 10 * DAY));
    w.setNow(NOW - 10 * DAY);
    w.api.events = [ev.km, ev.text];
    await syncIntervalsUser(w.deps(), UID);
    w.setNow(NOW);
    await syncIntervalsUser(w.deps(), UID);
    const env = makeEnv(NOW);
    const fsRow = { key: 'FS9', workout_date: `${String(ev.km.start_date_local).slice(0, 10)}T00:00:00`, name: 'FS tempo', workout_status_text: 'Planned', coach_assigned: true, is_race: false,
      has_actual_data: false, Activities: [{ activity_type_name: 'Run', planned_amount: 8, planned_amount_type: 'km' }] };
    w.fs.conns.set(UID, { provider: 'finalsurge', connVersion: 1, login: 'x', session: null, status: 'ok', errorCode: null, shareWithAI: true, connectedAt: NOW - 20 * DAY,
      lastSyncAt: NOW, lastAttemptAt: NOW, initialDone: true, notBefore: 0, failures: 0, leaseUntil: 0, planned: 1 });
    w.fs.plans.get(UID)!.set('FS9', { key: 'FS9', date: fsRow.workout_date.slice(0, 10), listHash: 'h', rowJson: JSON.stringify(fsRow), stepsJson: null, firstSeenAt: NOW - 20 * DAY, updatedAt: NOW, history: [] });
    const q: QueryDeps = { uid: UID, meta: env.meta, data: env.data, now: () => NOW, tz: 'UTC', plans: w.fs, planOffered: true, intervals: w.store, intervalsOffered: true };

    const res = await getPlannedWorkouts(q, { start_date: day(-15), end_date: day(0) }) as Record<string, unknown> & { planned_workouts: { source: string; id: string }[] };
    expect(res.source).toBe('Final Surge and Intervals.icu');
    expect(res.planned_workouts.map((p) => p.source).sort()).toEqual(['final_surge', 'intervals_icu', 'intervals_icu']);
    expect((res.coverage as { type: string }[]).map((c) => c.type)).toEqual(['TrainingPlan (Final Surge)', 'TrainingPlan (Intervals.icu)']);
    expect(res.notes).toEqual(expect.arrayContaining([expect.stringContaining('do not add them together'), expect.stringContaining('Intervals.icu\'s own estimates')]));

    // One run recorded that day: it is not guessed which service's plan it followed.
    const kmDay = String(ev.km.start_date_local).slice(0, 10);
    const s = Date.parse(`${kmDay}T07:00:00Z`);
    await upload(env, { type: 'HKWorkoutTypeIdentifier', caughtUp: true }, [{ k: 'w', id: '11111111-1111-4111-8111-111111111111', s, e: s + 50 * 60_000, act: 37, actName: 'Running', dur: 3000, en: 300, dist: 9000, src: 'Apple Watch', bid: 'com.apple.health' }]);
    const cmp = await comparePlanToActual(q, { start_date: day(-15), end_date: day(-1) }) as Record<string, unknown> & { days: { date: string; match: string; reason?: string; plan_id: string }[] };
    const both = cmp.days.filter((d) => d.date === kmDay);
    expect(both).toHaveLength(2);
    expect(both.every((d) => d.match === 'unresolved' && /more than one service/.test(d.reason ?? ''))).toBe(true);
    expect(cmp.plan_source).toBe('Final Surge and Intervals.icu');

    // Intervals.icu switched off for this account: only Final Surge, exactly as before.
    const fsOnly = await getPlannedWorkouts({ ...q, intervalsOffered: false }, { start_date: day(-15), end_date: day(0) }) as Record<string, unknown>;
    expect(fsOnly.source).toBe('Final Surge');
    expect((fsOnly.coverage as { type: string }[])[0]!.type).toBe('TrainingPlan');

    // Intervals.icu only.
    w.fs.conns.delete(UID);
    const icuOnly = await getPlannedWorkouts(q, { start_date: day(-15), end_date: day(0) }) as Record<string, unknown> & { planned_workouts: unknown[] };
    expect(icuOnly.source).toBe('Intervals.icu');
    expect(icuOnly.planned_workouts).toHaveLength(2);
    w.store.conns.delete(UID);
    await expect(getPlannedWorkouts(q, { start_date: day(-15), end_date: day(0) })).rejects.toMatchObject({ code: 'no_data', message: expect.stringContaining('Final Surge or Intervals.icu') });
  });
});

function base(id: number, date: string) {
  return { id, athlete_id: 'i100001', created_by_id: 'i100001', category: 'WORKOUT', type: 'Ride', name: `Ride ${id}`, start_date_local: `${date}T00:00:00`, moving_time: 3600, distance: 0, workout_doc: { steps: [] } };
}
