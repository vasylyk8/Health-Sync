import { beforeEach, describe, expect, it } from 'vitest';
import { AccountError } from '../../src/account.js';
import { FinalSurgeClient, FinalSurgeError, calendarDate } from '../../src/finalsurge/client.js';
import { connectFinalSurge, disconnectFinalSurge, finalSurgeOfferedTo, finalSurgeStatus, parseLogin, setFinalSurgeSharing } from '../../src/finalsurge/connect.js';
import { SYNC, chunks, realChanges, stableHash, syncUser } from '../../src/finalsurge/sync.js';
import { FakeCrypter, FakeFinalSurge, MemoryPlanStore } from '../helpers/finalsurge.js';

process.env.HS_LOG = 'off';
const NOW = Date.UTC(2026, 11, 8, 12);
const DAY = 86_400_000;
const day = (offset: number) => new Date(NOW + offset * DAY).toISOString().slice(0, 10);
const LOGIN = { email: 'runner@example.com', password: 'right-password' };

function setup() {
  const fs = new FakeFinalSurge();
  const store = new MemoryPlanStore();
  const crypter = new FakeCrypter();
  const client = () => new FinalSurgeClient({ fetchImpl: fs.fetch });
  const queued: string[] = [];
  let t = NOW;
  const now = () => t;
  const advance = (ms: number) => { t += ms; };
  store.addUser('u1');
  const connect = (value: unknown = LOGIN, offered = true) =>
    connectFinalSurge({ store, crypter, client: client(), hit: async () => true, enqueueSync: async (u) => { queued.push(u); }, now }, 'u1', value, offered);
  const sync = () => syncUser({ store, crypter, client: client(), now, sleep: async () => undefined }, 'u1');
  return { fs, store, crypter, connect, sync, queued, advance };
}

describe('Final Surge client', () => {
  it('reads dates as calendar days without timezone conversion', () => {
    expect(calendarDate('2026-12-09T00:00:00')).toBe('2026-12-09');
    expect(calendarDate('2026-12-09T23:30:00-08:00')).toBe('2026-12-09');
    expect(calendarDate('12/9/2026')).toBe('2026-12-09');
    expect(calendarDate('/Date(1796774400000)/')).toBe('2026-12-09');
    expect(calendarDate('/Date(1796792400000-0500)/')).toBe('2026-12-09');
    expect(calendarDate('soon')).toBeNull();
    expect(calendarDate(5)).toBeNull();
  });

  it('logs in and lists a window', async () => {
    const fs = new FakeFinalSurge();
    fs.workouts = [{ key: 'W1', date: '2026-12-09', title: 'Tempo' }, { key: 'W2', date: '2027-02-01', title: 'Far' }];
    const c = new FinalSurgeClient({ fetchImpl: fs.fetch });
    const s = await c.login(LOGIN.email, LOGIN.password);
    expect(s.userKey).toBe('U123');
    const rows = await c.listWorkouts(s, '2026-12-01', '2026-12-31');
    expect(rows.map((r) => [r.key, r.date])).toEqual([['W1', '2026-12-09']]);
    fs.listShape = 'bare';
    expect(await c.listWorkouts(s, '2026-12-01', '2026-12-31')).toHaveLength(1);
  });

  it('maps failures to clear codes', async () => {
    const fs = new FakeFinalSurge();
    const c = new FinalSurgeClient({ fetchImpl: fs.fetch });
    await expect(c.login(LOGIN.email, 'wrong')).rejects.toMatchObject({ code: 'bad_login' });
    fs.failNext.set('/login', { status: 401 });
    await expect(c.login(LOGIN.email, LOGIN.password)).rejects.toMatchObject({ code: 'bad_login' });
    fs.failNext.set('/login', { status: 429, headers: { 'retry-after': '120' } });
    await expect(c.login(LOGIN.email, LOGIN.password)).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 120_000 });
    fs.failNext.set('/login', { status: 503 });
    await expect(c.login(LOGIN.email, LOGIN.password)).rejects.toMatchObject({ code: 'unavailable' });
    fs.failNext.set('/login', { status: 200, body: '<html>maintenance</html>' });
    await expect(c.login(LOGIN.email, LOGIN.password)).rejects.toMatchObject({ code: 'bad_login' });
    const down = new FinalSurgeClient({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
    await expect(down.login(LOGIN.email, LOGIN.password)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('treats an unexpected list as a changed API', async () => {
    const fs = new FakeFinalSurge();
    const c = new FinalSurgeClient({ fetchImpl: fs.fetch });
    const s = await c.login(LOGIN.email, LOGIN.password);
    fs.failNext.set('/WorkoutList', { status: 200, body: JSON.stringify({ data: { rows: 'x' } }) });
    await expect(c.listWorkouts(s, '2026-12-01', '2026-12-31')).rejects.toMatchObject({ code: 'changed' });
    fs.failNext.set('/WorkoutList', { status: 200, body: JSON.stringify({ data: { a: [], b: [] } }) });
    await expect(c.listWorkouts(s, '2026-12-01', '2026-12-31')).rejects.toBeInstanceOf(FinalSurgeError);
  });

  it('explains a changed API with field names and statuses only, never values', async () => {
    const fs = new FakeFinalSurge();
    const c = new FinalSurgeClient({ fetchImpl: fs.fetch });
    const s = await c.login(LOGIN.email, LOGIN.password);
    fs.failNext.set('/WorkoutList', { status: 404 });
    await expect(c.listWorkouts(s, '2026-12-01', '2026-12-31')).rejects.toMatchObject({ code: 'changed', detail: '/WorkoutList status 404' });
    fs.failNext.set('/WorkoutList', { status: 200, body: JSON.stringify({ success: true, data: { Title: 'Secret tempo', '2026-12-09': 1, Notes: 'private' } }) });
    const err = await c.listWorkouts(s, '2026-12-01', '2026-12-31').catch((e: FinalSurgeError) => e);
    expect(err).toMatchObject({ code: 'changed' });
    expect(err.detail).toContain('Notes,Title');
    expect(JSON.stringify(err) + err.detail).not.toMatch(/Secret|private|2026/);
  });

  it('reads other list shapes and spellings, and skips rows it cannot read', async () => {
    const fs = new FakeFinalSurge();
    const c = new FinalSurgeClient({ fetchImpl: fs.fetch });
    const s = await c.login(LOGIN.email, LOGIN.password);
    const rows = [{ key: 'A1', workout_date: '2026-12-09T00:00:00' }, { id: 7, Date: '/Date(1796860800000)/' }, { type: 'rest' }];
    fs.failNext.set('/WorkoutList', { status: 200, body: JSON.stringify({ success: true, data: { workouts: rows } }) });
    expect((await c.listWorkouts(s, '2026-12-01', '2026-12-31')).map((r) => [r.key, r.date])).toEqual([['A1', '2026-12-09'], ['7', '2026-12-10']]);
    expect(c.skipped).toBe(1);
    expect(c.skippedFields).toBe('type');
  });
});

describe('connecting Final Surge', () => {
  it('is offered when switched on or to listed test accounts, always to the review account, never to the monitor', () => {
    expect(finalSurgeOfferedTo('u1', true, '')).toBe(true);
    expect(finalSurgeOfferedTo('u1', false, '')).toBe(false);
    // label of "u1" = first 8 hex of sha256("u1")
    expect(finalSurgeOfferedTo('u1', false, 'f5d3a6ab, 9a1b2c3d')).toBe(false);
    expect(finalSurgeOfferedTo('krok-reviewer-directory', true, '')).toBe(true);
    expect(finalSurgeOfferedTo('krok-reviewer-directory', false, '')).toBe(true);
    expect(finalSurgeOfferedTo('synthetic-monitor', true, '')).toBe(false);
  });

  it.each([[null], [{}], [{ email: 'x', password: 'p' }], [{ email: 'a@b.co', password: '' }], [{ email: 'a@b.co', password: 'a\nb' }], [{ email: 'a@b.co\n', password: 'p', extra: 1 }]])('rejects %j', (v) => {
    if (v && typeof v === 'object' && 'extra' in v) expect(parseLogin(v)).toEqual({ email: 'a@b.co', password: 'p' });
    else expect(() => parseLogin(v)).toThrow(AccountError);
  });

  it('refuses when not offered, and on a wrong password stores nothing', async () => {
    const { connect, store } = setup();
    await expect(connect(LOGIN, false)).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(connect({ ...LOGIN, password: 'wrong' })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(store.conns.size).toBe(0);
  });

  it('stores the login encrypted, starts the import, and never keeps the password in clear', async () => {
    const { connect, store, queued } = setup();
    const status = await connect();
    expect(status).toMatchObject({ offered: true, connected: true, status: 'syncing', shareWithAI: true, planned: 0 });
    expect(queued).toEqual(['u1']);
    expect(JSON.stringify([...store.conns.values()])).not.toContain('right-password');
    expect(JSON.stringify([...store.conns.values()])).not.toContain('runner@example.com');
  });

  it('is rate limited per account', async () => {
    const { store, crypter } = setup();
    const deps = { store, crypter, client: new FinalSurgeClient({ fetchImpl: new FakeFinalSurge().fetch }), hit: async () => false, enqueueSync: async () => undefined };
    await expect(connectFinalSurge(deps, 'u1', LOGIN, true)).rejects.toMatchObject({ code: 'resource-exhausted' });
  });

  it('sharing with AI is on once connected and can still be switched by the API; disconnect removes login and plans', async () => {
    const { connect, store, sync, fs } = setup();
    fs.workouts = [{ key: 'W1', date: day(1), title: 'Tempo' }];
    await connect();
    await sync();
    expect((await setFinalSurgeSharing(store, 'u1', { on: true })).shareWithAI).toBe(true);
    await expect(setFinalSurgeSharing(store, 'u1', { on: 'yes' })).rejects.toBeInstanceOf(AccountError);
    expect(await store.listPlanned('u1')).toHaveLength(1);
    await disconnectFinalSurge(store, 'u1');
    expect(await finalSurgeStatus(store, 'u1', true)).toMatchObject({ connected: false, planned: 0 });
    expect(await store.listPlanned('u1')).toHaveLength(0);
    await expect(setFinalSurgeSharing(store, 'u1', { on: true })).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});

describe('the review account\'s sample plan', () => {
  const REVIEWER = 'krok-reviewer-directory';
  async function withSample() {
    const store = new MemoryPlanStore();
    store.addUser(REVIEWER);
    await store.connect(REVIEWER, { login: '', session: null, shareWithAI: true }, NOW);
    store.conns.get(REVIEWER)!.sample = true;
    return store;
  }

  it('survives Disconnect', async () => {
    const store = await withSample();
    await expect(disconnectFinalSurge(store, REVIEWER)).resolves.toEqual({ ok: true });
    expect((await store.getConnection(REVIEWER))?.sample).toBe(true);
  });

  it('is never replaced by a login and Final Surge is never contacted', async () => {
    const store = await withSample();
    const fs = new FakeFinalSurge();
    let calls = 0;
    const client = new FinalSurgeClient({ fetchImpl: async (...a: Parameters<typeof fs.fetch>) => { calls++; return fs.fetch(...a); } });
    const status = await connectFinalSurge({ store, crypter: new FakeCrypter(), client, hit: async () => true, enqueueSync: async () => undefined, now: () => NOW }, REVIEWER, LOGIN, true);
    expect(status).toMatchObject({ connected: true });
    expect(calls).toBe(0);
    expect((await store.getConnection(REVIEWER))?.sample).toBe(true);
  });

  it('a normal account still disconnects as before', async () => {
    const { connect, store } = setup();
    await connect();
    await disconnectFinalSurge(store, 'u1');
    expect(await store.getConnection('u1')).toBeNull();
  });
});

describe('syncing the plan', () => {
  let env: ReturnType<typeof setup>;
  beforeEach(async () => {
    env = setup();
    env.fs.workouts = [
      { key: 'OLD', date: day(-200), title: 'Long ago', steps: { target_options: [{ sport: 'run', steps: [{ type: 'step', durationType: 'TIME', duration: 600 }] }] } },
      { key: 'W1', date: day(1), title: 'Intervals', steps: { target_options: [{ sport: 'run', steps: [{ type: 'repeat', repeats: 6, data: [{ type: 'step', duration: 180 }] }] }] } },
      { key: 'W2', date: day(3), title: 'Easy' },
      { key: 'FAR', date: day(60), title: 'Beyond the window' },
    ];
    await env.connect();
  });

  it('first import reads 12 months back and 6 weeks ahead, with steps', async () => {
    const r = await env.sync();
    expect(r.outcome).toBe('ok');
    const plans = await env.store.listPlanned('u1');
    expect(plans.map((p) => p.key).sort()).toEqual(['OLD', 'W1', 'W2']);
    expect(JSON.parse(plans.find((p) => p.key === 'W1')!.stepsJson!)).toMatchObject({ target_options: [{ steps: [{ repeats: 6 }] }] });
    expect(env.store.conns.get('u1')).toMatchObject({ status: 'ok', initialDone: true, planned: 3, leaseUntil: 0, errorCode: null });
  });

  it('a routine run fetches steps only for new or edited workouts, and keeps the earlier version', async () => {
    await env.sync();
    env.fs.calls = [];
    env.advance(3 * 3_600_000);
    expect((await env.sync()).upserts).toBe(0);
    expect(env.fs.calls).not.toContain('/WorkoutBuilderGet');
    expect(env.fs.calls).not.toContain('/login'); // the stored session is reused
    env.fs.workouts[1]!.title = 'Intervals (shortened)';
    env.fs.workouts[1]!.date = day(2);
    env.fs.calls = [];
    expect((await env.sync()).upserts).toBe(1);
    expect(env.fs.calls.filter((c) => c === '/WorkoutBuilderGet')).toHaveLength(1);
    const w1 = (await env.store.listPlanned('u1')).find((p) => p.key === 'W1')!;
    expect(w1.date).toBe(day(2));
    expect(w1.history).toHaveLength(1);
    expect(w1.history[0]!.date).toBe(day(1));
    expect(w1.firstSeenAt).toBe(NOW);
  });

  it('removes a workout the coach deleted, but only after a complete listing', async () => {
    await env.sync();
    env.fs.workouts = env.fs.workouts.filter((w) => w.key !== 'W2');
    env.advance(3 * 3_600_000);
    env.fs.failNext.set('/WorkoutList', { status: 503 });
    const failed = await env.sync();
    expect(failed).toMatchObject({ outcome: 'error', code: 'unavailable' });
    expect((await env.store.listPlanned('u1')).map((p) => p.key)).toContain('W2');
    expect(env.store.conns.get('u1')).toMatchObject({ status: 'error', failures: 1, leaseUntil: 0 });
    expect(env.store.conns.get('u1')!.notBefore).toBeGreaterThan(NOW);
    // Skipped until the backoff passes, then it completes and removes W2.
    expect((await env.sync()).outcome).toBe('skipped');
    env.advance(2 * 3_600_000);
    expect(await env.sync()).toMatchObject({ outcome: 'ok', deletes: 1 });
    expect((await env.store.listPlanned('u1')).map((p) => p.key)).not.toContain('W2');
    expect(env.store.conns.get('u1')).toMatchObject({ status: 'ok', failures: 0, planned: 2 });
  });

  it('stops with a changed-format error when no listed row can be read', async () => {
    env.fs.workouts = [];
    env.fs.extraRows = [{ Title: 'Secret', Notes: 'private' }];
    expect(await env.sync()).toMatchObject({ outcome: 'error', code: 'changed' });
    expect(env.store.conns.get('u1')).toMatchObject({ status: 'error', errorCode: 'changed' });
  });

  it('ignores signed links that change on every request, and stores no links or empty step answers', async () => {
    await env.sync();
    const first = env.fs.calls.length;
    env.advance(3 * 3_600_000);
    expect(await env.sync()).toMatchObject({ outcome: 'ok', upserts: 0 });
    expect(env.fs.calls.slice(first).filter((c) => c === '/WorkoutBuilderGet')).toHaveLength(0);
    const docs = await env.store.listPlanned('u1');
    expect(docs.every((d) => !d.rowJson.includes('MapURL') && d.history.length === 0)).toBe(true);
    expect(docs.some((d) => d.stepsJson === null)).toBe(true);
  });

  it('keeps only real edits in a workout history, dropping link-only differences', () => {
    const v = (name: string, map: string, steps: string | null = null) => ({ changedAt: 1, date: '2026-12-09', rowJson: JSON.stringify({ name, MapURL: map }), stepsJson: steps });
    const envelope = JSON.stringify({ success: true, call_id: 'x', data: null });
    const kept = realChanges({ date: '2026-12-09', rowJson: '{"name":"Tempo"}', stepsJson: null },
      [v('Tempo', 'a', envelope), v('Tempo', 'b'), v('Easy', 'c'), v('Easy', 'd', envelope)]);
    expect(kept).toHaveLength(1);
    expect(JSON.parse(kept[0]!.rowJson)).toEqual({ name: 'Easy' });
  });

  it('keeps every stored workout when a listing had rows it could not read', async () => {
    await env.sync();
    env.fs.workouts = env.fs.workouts.filter((w) => w.key !== 'W2');
    env.fs.extraRows = [{ type: 'rest' }];
    env.advance(3 * 3_600_000);
    expect(await env.sync()).toMatchObject({ outcome: 'ok', deletes: 0 });
    expect((await env.store.listPlanned('u1')).map((p) => p.key)).toContain('W2');
    env.fs.extraRows = [];
    env.advance(3 * 3_600_000);
    expect(await env.sync()).toMatchObject({ outcome: 'ok', deletes: 1 });
  });

  it('logs in again once when the session expires, and stores the new session encrypted', async () => {
    await env.sync();
    const before = env.store.conns.get('u1')!.session;
    env.fs.expireToken = true;
    env.fs.calls = [];
    env.advance(3 * 3_600_000);
    expect((await env.sync()).outcome).toBe('ok');
    expect(env.fs.calls.filter((c) => c === '/login')).toHaveLength(1);
    expect(env.store.conns.get('u1')!.session).not.toBe(before);
  });

  it('asks the user to reconnect after a password change, and stops trying', async () => {
    await env.sync();
    env.fs.password = 'changed';
    env.fs.expireToken = true;
    env.advance(3 * 3_600_000);
    expect(await env.sync()).toMatchObject({ outcome: 'reconnect', code: 'bad_login' });
    expect(env.store.conns.get('u1')).toMatchObject({ status: 'reconnect', session: null });
    expect(await env.store.dueConnections(NOW + 30 * DAY, 10)).toEqual([]);
    env.fs.calls = [];
    expect((await env.sync()).outcome).toBe('skipped');
    expect(env.fs.calls).toEqual([]);
  });

  it('honours Final Surge asking to slow down', async () => {
    env.fs.failNext.set('/WorkoutList', { status: 429, headers: { 'retry-after': '7200' } });
    expect(await env.sync()).toMatchObject({ outcome: 'error', code: 'rate_limited' });
    expect(env.store.conns.get('u1')!.notBefore).toBe(NOW + 7_200_000);
  });

  it('flags a changed API as an error without losing stored plans', async () => {
    await env.sync();
    env.advance(3 * 3_600_000);
    env.fs.failNext.set('/WorkoutList', { status: 200, body: '{"data":"nope"}' });
    expect(await env.sync()).toMatchObject({ outcome: 'error', code: 'changed' });
    expect(await env.store.listPlanned('u1')).toHaveLength(3);
  });

  it('writes nothing when the account starts deleting during a sync', async () => {
    env.store.beforeWrite = () => { env.store.users.get('u1')!.deleting = true; };
    expect((await env.sync()).outcome).toBe('discarded');
    expect(await env.store.listPlanned('u1')).toHaveLength(0);
  });

  it('writes nothing when the user disconnects or reconnects during a sync', async () => {
    env.store.beforeWrite = () => { void env.store.disconnect('u1'); };
    expect((await env.sync()).outcome).toBe('discarded');
    expect(await env.store.listPlanned('u1')).toHaveLength(0);
    expect(env.store.conns.size).toBe(0);
  });

  it('never decrypts another account’s login', async () => {
    const conn = env.store.conns.get('u1')!;
    env.store.addUser('u2');
    env.store.conns.set('u2', { ...conn });
    const r = await syncUser({ store: env.store, crypter: env.crypter, client: new FinalSurgeClient({ fetchImpl: env.fs.fetch }), now: () => NOW, sleep: async () => undefined }, 'u2');
    expect(r).toMatchObject({ outcome: 'error', code: 'crypto' });
  });

  it('skips a run while another holds the lease', async () => {
    await env.store.lease('u1', NOW, SYNC.leaseMs);
    expect((await env.sync()).outcome).toBe('skipped');
  });

  it('spreads a long first import over several runs, nearest days first', async () => {
    env.fs.workouts = Array.from({ length: SYNC.maxDetailCalls + 5 }, (_, i) => ({ key: `K${i}`, date: day(-i * 2), title: `Run ${i}` }));
    const first = await env.sync();
    expect(first.outcome).toBe('more');
    expect(env.store.conns.get('u1')!.initialDone).toBe(false);
    const stored = (await env.store.listPlanned('u1')).map((p) => p.key);
    expect(stored).toContain('K0');
    expect(stored).not.toContain(`K${SYNC.maxDetailCalls + 4}`);
    expect((await env.sync()).outcome).toBe('ok');
    expect(await env.store.listPlanned('u1')).toHaveLength(SYNC.maxDetailCalls + 5);
    expect(env.store.conns.get('u1')).toMatchObject({ initialDone: true, planned: SYNC.maxDetailCalls + 5 });
  });
});

describe('helpers', () => {
  it('hashes JSON independent of key order', () => {
    expect(stableHash({ a: 1, b: [{ c: 2, d: 3 }] })).toBe(stableHash({ b: [{ d: 3, c: 2 }], a: 1 }));
    expect(stableHash({ a: 1 })).not.toBe(stableHash({ a: 2 }));
  });
  it('splits a window into list calls of at most a month', () => {
    const c = chunks(Date.UTC(2026, 0, 1), Date.UTC(2026, 2, 15));
    expect(c[0]).toEqual(['2026-01-01', '2026-01-31']);
    expect(c.at(-1)![1]).toBe('2026-03-15');
    expect(c).toHaveLength(3);
  });
});
