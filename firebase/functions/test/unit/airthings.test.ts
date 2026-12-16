import { describe, expect, it } from 'vitest';
import { AirthingsClient, AirthingsError } from '../../src/airthings/client.js';
import { airthingsBeforeDelete, airthingsOfferedTo, airthingsStatus, connectAirthings, disconnectAirthings, parseCredentials } from '../../src/airthings/connect.js';
import { buildDays, roomLabels, safeTz, type DeviceSeries } from '../../src/airthings/map.js';
import type { AirthingsConnection, AirthingsStore, AirthingsSyncGuard } from '../../src/airthings/store.js';
import { syncAirthingsUser } from '../../src/airthings/sync.js';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { getDailyContext } from '../../src/query/health.js';
import { deps, makeEnv } from '../helpers/memory.js';

class FakeCrypter implements Crypter {
  async encrypt(uid: string, plaintext: string) { return `enc:${uid}:${plaintext}`; }
  async decrypt(uid: string, ciphertext: string) {
    const prefix = `enc:${uid}:`;
    if (!ciphertext.startsWith(prefix)) throw new Error('wrong_uid');
    return ciphertext.slice(prefix.length);
  }
}

const emptyConn = (connVersion: number): AirthingsConnection => ({
  provider: 'airthings', connVersion, credentials: null, status: 'disconnected', errorCode: null, connectedAt: 0, lastSyncAt: null, lastAttemptAt: null,
  lastFullReconcileAt: null, initialDone: false, notBefore: Number.MAX_SAFE_INTEGER, failures: 0, leaseUntil: 0, rooms: 0, days: 0, knownDays: [],
});

class MemoryAirthingsStore implements AirthingsStore {
  conns = new Map<string, AirthingsConnection>();
  generations = new Map<string, number>();
  deleting = new Set<string>();
  tz: string | null = 'Europe/Amsterdam';
  onConnVersion?: (uid: string, v: number) => void;

  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async connect(uid: string, credentials: string, now: number) {
    if (this.deleting.has(uid)) return null;
    const prevVersion = this.conns.get(uid)?.connVersion ?? 0;
    const connVersion = prevVersion + 1;
    this.conns.set(uid, { ...emptyConn(connVersion), credentials, status: 'syncing', connectedAt: now, notBefore: 0 });
    this.onConnVersion?.(uid, connVersion);
    return { guard: { uid, generation: this.generations.get(uid) ?? 1, connVersion }, prevVersion };
  }
  async beginDisconnect(uid: string, now: number) {
    const prev = this.conns.get(uid);
    if (!prev || prev.status === 'disconnected') return null;
    const disconnectVersion = prev.connVersion + 1;
    this.conns.set(uid, { ...prev, connVersion: disconnectVersion, credentials: null, status: 'disconnecting', leaseUntil: now + 600_000 });
    this.onConnVersion?.(uid, disconnectVersion);
    return { oldVersion: prev.connVersion, disconnectVersion };
  }
  async finishDisconnect(uid: string, disconnectVersion: number) {
    const cur = this.conns.get(uid);
    if (cur && cur.connVersion === disconnectVersion && cur.status === 'disconnecting') this.conns.set(uid, emptyConn(disconnectVersion));
  }
  async lease(uid: string, now: number, ms: number) {
    if (this.deleting.has(uid)) return null;
    const c = this.conns.get(uid);
    if (!c || !c.credentials || ['disconnecting', 'disconnected', 'reconnect'].includes(c.status) || c.leaseUntil > now) return null;
    c.leaseUntil = now + ms;
    c.lastAttemptAt = now;
    return { guard: { uid, generation: this.generations.get(uid) ?? 1, connVersion: c.connVersion }, conn: { ...c }, tz: this.tz };
  }
  async update(g: AirthingsSyncGuard, patch: Partial<AirthingsConnection>) {
    if (this.deleting.has(g.uid) || (this.generations.get(g.uid) ?? 1) !== g.generation) return false;
    const c = this.conns.get(g.uid);
    if (!c || c.connVersion !== g.connVersion || c.status === 'disconnecting' || c.status === 'disconnected') return false;
    this.conns.set(g.uid, { ...c, ...patch });
    return true;
  }
  async dueConnections(now: number, limit: number) {
    return [...this.conns.entries()]
      .filter(([, c]) => !!c.credentials && c.leaseUntil <= now && c.notBefore <= now && ['ok', 'syncing', 'error'].includes(c.status))
      .slice(0, limit)
      .map(([uid]) => uid);
  }
}

const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-13T00:00:00Z');
/** Hourly UTC timestamps from 2026-12-13T00:00Z to 2026-12-15T11:00Z (60 entries). */
const TIMES = Array.from({ length: 60 }, (_, i) => new Date(T0 + i * HOUR).toISOString().replace('.000Z', 'Z'));
/** Amsterdam is UTC+1 in December: local hour of an entry. */
const localHour = (t: string) => (new Date(t).getUTCHours() + 1) % 24;
const isNight = (t: string) => localHour(t) >= 23 || localHour(t) < 7;
const CO2 = TIMES.map((t) => (isNight(t) ? 1000 : 600));
const TEMP = TIMES.map((t) => (isNight(t) ? 18 : 21));

const series = (label: string, over: Partial<DeviceSeries> = {}): DeviceSeries => ({
  label, time: TIMES, columns: { co2: CO2, temp: TEMP, radonShortTermAvg: TIMES.map(() => 48), humidity: TIMES.map(() => 45.04) },
  units: { co2: 'ppm', temp: 'c', radonShortTermAvg: 'bq', humidity: 'pct' }, ...over,
});

describe('airthings mapping', () => {
  it('labels rooms from the device name and keeps duplicates apart', () => {
    const labels = roomLabels([
      { serialNumber: '2930111111', name: 'Living room', productName: 'Wave Plus' },
      { serialNumber: '2930222222', name: 'Bed@room', productName: null },
      { serialNumber: '2930333333', name: '', productName: 'Corentium Home 2' },
      { serialNumber: '2930444444', name: 'Living room', productName: null },
    ]);
    expect([...labels.values()]).toEqual(['Living room 1111', 'Bedroom', 'Corentium Home 2', 'Living room 4444']);
    expect(roomLabels([{ serialNumber: '2930555555', name: '', productName: null }]).get('2930555555')).toBe('Airthings 5555');
  });

  it('builds local days: average, peak hour, night average, hours with data; keeps rooms apart', () => {
    const { days, skipped } = buildDays([series('Living room'), series('Bedroom', { columns: { co2: CO2.map((x) => x + 100) }, units: { co2: 'ppm' } })], 'Europe/Amsterdam', '2026-12-12', '2026-12-15');
    expect(skipped).toEqual([]);
    expect(days.map((d) => d.day)).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
    const d14 = days[1]!.m;
    // 8 night hours at 1000 and 16 day hours at 600 -> 733.3.
    expect(d14['airCo2PpmAvg@Living room']).toBe(733.3);
    expect(d14['airCo2PpmPeakHour@Living room']).toBe(1000);
    expect(d14['airCo2PpmNightAvg@Living room']).toBe(1000);
    expect(d14['airTempCLowHour@Living room']).toBe(18);
    expect(d14['airTempCPeakHour@Living room']).toBe(21);
    expect(d14['airRadonBqM3Avg@Living room']).toBe(48);
    expect(d14['airHumidityPctAvg@Living room']).toBe(45);
    expect(d14['airHours@Living room']).toBe(24);
    // The other room has its own numbers, never averaged in.
    expect(d14['airCo2PpmAvg@Bedroom']).toBe(833.3);
    expect(d14['airTempCAvg@Bedroom']).toBeUndefined();
    // Local days are not UTC days: the first entry (00:00Z) is 01:00 local, the last (11:00Z on the 15th) is 12:00 local.
    expect(days[0]!.m['airHours@Living room']).toBe(23);
    expect(days[2]!.m['airHours@Living room']).toBe(13);
  });

  it('writes only whole local days inside the window and never converts an unexpected unit', () => {
    const { days, skipped } = buildDays([series('Hall', { units: { co2: 'ppm', temp: 'f', radonShortTermAvg: 'pci', humidity: 'pct' } })], 'Europe/Amsterdam', '2026-12-14', '2026-12-14');
    expect(days.map((d) => d.day)).toEqual(['2026-12-14']);
    expect(skipped.sort()).toEqual(['radonShortTermAvg', 'temp']);
    const m = days[0]!.m;
    expect(Object.keys(m).some((k) => k.startsWith('airTempC') || k.startsWith('airRadon'))).toBe(false);
    expect(m['airCo2PpmAvg@Hall']).toBe(733.3);
    // Nulls (a sensor the device lacks, a missing hour) are not zeros.
    const holes = buildDays([series('Hall', { columns: { co2: CO2.map((x, i) => (i % 2 ? null : x)) }, units: { co2: 'ppm' } })], 'UTC', '2026-12-13', '2026-12-15').days;
    expect(holes[1]!.m['airHours@Hall']).toBe(12);
  });

  it('falls back to UTC for an unknown timezone', () => {
    expect(safeTz('Mars/Olympus')).toBe('UTC');
    expect(safeTz(undefined)).toBe('UTC');
    expect(safeTz('America/New_York')).toBe('America/New_York');
  });
});

describe('airthings connect', () => {
  it('is never offered to the reviewer or the synthetic monitor, and only to testers until the flag is on', () => {
    expect(airthingsOfferedTo('synthetic-1', true, '')).toBe(false);
    expect(airthingsOfferedTo('someone', false, '')).toBe(false);
    expect(airthingsOfferedTo('someone', true, '')).toBe(true);
  });

  it('checks what the user pastes', () => {
    expect(parseCredentials({ clientId: ' b8a19a7d-64cd-4281-9999-3ffacc726fe3 ', clientSecret: '82bfed8b-793a-4423-9999-7491303354a0' }).clientId).toBe('b8a19a7d-64cd-4281-9999-3ffacc726fe3');
    expect(() => parseCredentials({ clientId: '', clientSecret: 'x'.repeat(20) })).toThrow(/Client ID/);
    expect(() => parseCredentials({ clientId: 'x'.repeat(20), clientSecret: 'bad secret\n' })).toThrow(/Client Secret/);
    expect(() => parseCredentials('nope')).toThrow();
  });

  function fakeAirthings(opts: { devices?: unknown[]; tokenStatus?: number } = {}) {
    const calls: string[] = [];
    const client = new AirthingsClient(async (u, init) => {
      const url = new URL(String(u));
      calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
      if (url.pathname === '/v1/token') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body).toMatchObject({ grant_type: 'client_credentials', scope: ['read:device:current_values'] });
        return opts.tokenStatus ? jsonRes({ error: 'x' }, opts.tokenStatus) : jsonRes({ access_token: 'at', expires_in: 3600 });
      }
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer at');
      if (url.pathname === '/v1/accounts') return jsonRes({ accounts: [{ id: 'acc-1' }] });
      if (url.pathname === '/v1/accounts/acc-1/devices') return jsonRes({ devices: opts.devices ?? [{ serialNumber: '2930111111', name: 'Living room', productName: 'Wave Plus', type: 'WAVE_PLUS', sensors: ['co2'] }] });
      return jsonRes({}, 404);
    }, 'https://api.example', 'https://accounts.example/v1/token');
    return { client, calls };
  }
  const creds = { clientId: 'b8a19a7d-64cd-4281-9999-3ffacc726fe3', clientSecret: '82bfed8b-793a-4423-9999-7491303354a0' };

  it('verifies the id and secret, stores them encrypted and queues the first sync', async () => {
    const store = new MemoryAirthingsStore();
    const queued: string[] = [];
    const { client } = fakeAirthings();
    const view = await connectAirthings({ store, crypter: new FakeCrypter(), client, hit: async () => true, enqueueSync: async (u) => { queued.push(u); }, now: () => 5000 }, 'u1', creds, true);
    expect(view).toMatchObject({ connected: true, status: 'syncing' });
    expect(queued).toEqual(['u1']);
    expect(store.conns.get('u1')!.credentials).toMatch(/^enc:u1:/);
    expect(JSON.stringify(view)).not.toContain(creds.clientSecret);
  });

  it('refuses wrong credentials, an account without devices, a rate-limited user and a user it is not offered to; stores nothing', async () => {
    const mk = (c: AirthingsClient, hit = async () => true) => ({ store, crypter: new FakeCrypter(), client: c, hit, enqueueSync: async () => undefined });
    const store = new MemoryAirthingsStore();
    await expect(connectAirthings(mk(fakeAirthings({ tokenStatus: 401 }).client), 'u1', creds, true)).rejects.toThrow(/did not accept/);
    await expect(connectAirthings(mk(fakeAirthings({ devices: [] }).client), 'u1', creds, true)).rejects.toThrow(/no devices/);
    await expect(connectAirthings(mk(fakeAirthings().client, async () => false), 'u1', creds, true)).rejects.toThrow(/Too many/);
    await expect(connectAirthings(mk(fakeAirthings().client), 'u1', creds, false)).rejects.toThrow(/not available/);
    await expect(connectAirthings(mk(fakeAirthings({ tokenStatus: 503 }).client), 'u1', creds, true)).rejects.toThrow(/could not be reached/);
    expect(store.conns.size).toBe(0);
  });
});

describe('airthings sync', () => {
  /** An Airthings that serves TIMES for one room, 24 entries a page, honouring start/end and the cursor. */
  function fakeApi(state: { fail?: number; retryAfter?: string; values?: { co2: number[] }; seen: { start: string; end: string; cursor: string | null }[] }) {
    return new AirthingsClient(async (u) => {
      const url = new URL(String(u));
      if (url.pathname === '/v1/token') return state.fail === 401 ? jsonRes({}, 401) : jsonRes({ access_token: 'at', expires_in: 3600 });
      if (state.fail === 429) return jsonRes({ message: 'slow down' }, 429, { 'X-RateLimit-Retry-After': state.retryAfter ?? '1800' });
      if (url.pathname === '/v1/accounts') return jsonRes({ accounts: [{ id: 'acc-1' }] });
      if (url.pathname === '/v1/accounts/acc-1/devices') return jsonRes({ devices: [{ serialNumber: '2930111111', name: 'Living room', productName: 'Wave Plus', sensors: ['co2', 'temp', 'radonShortTermAvg'] }] });
      if (url.pathname.endsWith('/samples')) {
        const q = url.searchParams;
        expect(q.get('resolution')).toBe('HOUR');
        expect(q.get('unit')).toBe('metric');
        const cursor = q.get('cursor');
        state.seen.push({ start: q.get('start')!, end: q.get('end')!, cursor });
        const from = cursor ? Number(Buffer.from(cursor, 'base64').toString()) : 0;
        const to = Math.min(from + 24, TIMES.length);
        const co2 = state.values?.co2 ?? CO2;
        return jsonRes({
          data: { time: TIMES.slice(from, to), co2: co2.slice(from, to), temp: TEMP.slice(from, to), radonShortTermAvg: TIMES.slice(from, to).map(() => 48), lux: null },
          start: '2026-11-01T00:00:00Z', end: '2026-12-15T12:00:00Z',
          units: { co2: 'ppm', temp: 'c', radonShortTermAvg: 'bq' },
          cursor: to < TIMES.length ? Buffer.from(String(to)).toString('base64') : null,
        });
      }
      return jsonRes({}, 404);
    }, 'https://api.example', 'https://accounts.example/v1/token');
  }

  async function setup() {
    const now = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(now);
    const store = new MemoryAirthingsStore();
    store.generations.set(env.uid, 1);
    store.onConnVersion = (uid, v) => { env.meta.connections.set(`${uid}/airthings`, v); };
    const crypter = new FakeCrypter();
    const sources = { meta: env.meta, data: env.data, now: () => env.now };
    await store.connect(env.uid, await crypter.encrypt(env.uid, JSON.stringify({ clientId: 'cid', clientSecret: 'csecret' })), now);
    return { now, env, store, crypter, sources };
  }

  it('imports hourly readings as local days, pages with the first response\'s start and end, and serves them labelled "Airthings"', async () => {
    const { now, env, store, crypter, sources } = await setup();
    const state = { seen: [] as { start: string; end: string; cursor: string | null }[] };
    const client = fakeApi(state);
    expect(await syncAirthingsUser({ store, sources, crypter, client, now: () => env.now }, env.uid)).toBe('ok');
    // Three pages; the later ones repeat the first response's fixed start and end.
    expect(state.seen).toHaveLength(3);
    expect(state.seen[1]).toMatchObject({ start: '2026-11-01T00:00:00Z', end: '2026-12-15T12:00:00Z' });
    expect(state.seen[0]!.start).toBe('2025-12-15T12:00:00Z');
    expect(store.conns.get(env.uid)).toMatchObject({ status: 'ok', rooms: 1, days: 3, knownDays: ['2026-12-13', '2026-12-14', '2026-12-15'], initialDone: true });

    const daily = await getDailyContext(deps(env), { start_date: '2026-12-13', end_date: '2026-12-15', timezone: 'UTC' });
    expect(daily.notes).toEqual(expect.arrayContaining([expect.stringContaining('Airthings values are indoor air readings per room')]));
    const at = daily.other_sources!.find((s) => s.source === 'Airthings')!;
    const d14 = at.days!.find((d) => d.date === '2026-12-14') as Record<string, unknown>;
    expect(d14).toMatchObject({ 'airCo2PpmAvg@Living room': 733.3, 'airCo2PpmNightAvg@Living room': 1000, 'airHours@Living room': 24, 'airRadonBqM3Avg@Living room': 48 });
    // Nothing is mixed into Apple Health's own rows.
    expect(Object.keys((daily.days as Record<string, unknown>[])[0] ?? {}).some((k) => k.startsWith('air'))).toBe(false);
    // The "air" group selects only these.
    const air = await getDailyContext(deps(env), { start_date: '2026-12-14', end_date: '2026-12-14', timezone: 'UTC', groups: ['air'] });
    expect(Object.keys(air.other_sources!.find((s) => s.source === 'Airthings')!.days![0]!).every((k) => k === 'date' || k.startsWith('air'))).toBe(true);

    // Routine sync 3 hours later re-reads 4 days with one request: the changed hour replaces the old value, no duplicates.
    env.now = now + 3 * HOUR;
    store.conns.get(env.uid)!.notBefore = 0;
    state.seen.length = 0;
    const changed = CO2.map((x, i) => (i === 40 ? 2000 : x));
    expect(await syncAirthingsUser({ store, sources, crypter, client: fakeApi({ ...state, values: { co2: changed } }), now: () => env.now }, env.uid)).toBe('ok');
    expect(state.seen[0]!.start).toBe('2026-12-11T12:00:00Z'); // noon before the first whole local day, so its night is complete
    const again = await getDailyContext(deps(env), { start_date: '2026-12-14', end_date: '2026-12-14', timezone: 'UTC' });
    const row = again.other_sources!.find((s) => s.source === 'Airthings')!.days as Record<string, unknown>[];
    expect(row).toHaveLength(1);
    expect(row[0]!['airCo2PpmPeakHour@Living room']).toBe(2000);
  });

  it('keeps night averages on the first day of a routine window and removes no days on an empty answer', async () => {
    const { env, store, crypter, sources } = await setup();
    const state = { seen: [] as { start: string; end: string; cursor: string | null }[] };
    await syncAirthingsUser({ store, sources, crypter, client: fakeApi(state), now: () => env.now }, env.uid);
    env.now += 3 * HOUR;
    store.conns.get(env.uid)!.notBefore = 0;
    await syncAirthingsUser({ store, sources, crypter, client: fakeApi({ seen: [] }), now: () => env.now }, env.uid);
    const d = await getDailyContext(deps(env), { start_date: '2026-12-12', end_date: '2026-12-15', timezone: 'UTC' });
    const rows = d.other_sources!.find((x) => x.source === 'Airthings')!.days as Record<string, unknown>[];
    expect(rows.every((r) => r['airCo2PpmNightAvg@Living room'] !== undefined || r.date === '2026-12-15')).toBe(true);

    // Airthings answers 200 with no devices: nothing is removed.
    env.now += 3 * HOUR;
    store.conns.get(env.uid)!.notBefore = 0;
    const empty = new AirthingsClient(async (u) => {
      const p = new URL(String(u)).pathname;
      if (p === '/v1/token') return jsonRes({ access_token: 'at', expires_in: 3600 });
      if (p === '/v1/accounts') return jsonRes({ accounts: [{ id: 'acc-1' }] });
      return jsonRes({ devices: [] });
    }, 'https://api.example', 'https://accounts.example/v1/token');
    await syncAirthingsUser({ store, sources, crypter, client: empty, now: () => env.now }, env.uid);
    const after = await getDailyContext(deps(env), { start_date: '2026-12-13', end_date: '2026-12-15', timezone: 'UTC' });
    expect(after.other_sources!.find((x) => x.source === 'Airthings')!.days).toHaveLength(3);
  });

  it('removes everything on disconnect and deletes the stored credentials first', async () => {
    const { env, store, crypter, sources } = await setup();
    const client = fakeApi({ seen: [] });
    await syncAirthingsUser({ store, sources, crypter, client, now: () => env.now }, env.uid);
    await disconnectAirthings({ store, sources }, env.uid);
    expect(store.conns.get(env.uid)).toMatchObject({ status: 'disconnected', credentials: null, knownDays: [] });
    expect(await airthingsStatus(store, env.uid, true)).toMatchObject({ connected: false });
    const daily = await getDailyContext(deps(env), { start_date: '2026-12-13', end_date: '2026-12-15', timezone: 'UTC' });
    expect(daily.other_sources ?? []).toHaveLength(0);
    // A sync that was running when the user disconnected writes nothing.
    expect(await syncAirthingsUser({ store, sources, crypter, client, now: () => env.now }, env.uid)).toBe('skipped');
    // Deleting the account drops the credentials too.
    await store.connect(env.uid, 'enc:x', env.now);
    await airthingsBeforeDelete(store, env.uid);
    expect(store.conns.get(env.uid)!.credentials).toBeNull();
  });

  it('parks the connection as "reconnect" when Airthings refuses the client, and backs off on the rate limit', async () => {
    const { env, store, crypter, sources } = await setup();
    expect(await syncAirthingsUser({ store, sources, crypter, client: fakeApi({ fail: 401, seen: [] }), now: () => env.now }, env.uid)).toBe('reconnect');
    expect(store.conns.get(env.uid)).toMatchObject({ status: 'reconnect', errorCode: 'auth', notBefore: Number.MAX_SAFE_INTEGER });
    expect(await store.dueConnections(env.now + 10 * 86_400_000, 10)).toEqual([]);
    expect(await airthingsStatus(store, env.uid, true)).toMatchObject({ connected: true, status: 'reconnect' });

    const t = await setup();
    expect(await syncAirthingsUser({ store: t.store, sources: t.sources, crypter: t.crypter, client: fakeApi({ fail: 429, retryAfter: '9000', seen: [] }), now: () => t.env.now }, t.env.uid)).toBe('error');
    const c = t.store.conns.get(t.env.uid)!;
    expect(c).toMatchObject({ status: 'error', errorCode: 'rate_limited', failures: 1 });
    expect(c.notBefore).toBe(t.env.now + 3600 * 1000); // the wait is capped at one hour
  });

  it('writes nothing when the listing never finishes', async () => {
    const { env, store, crypter, sources } = await setup();
    const endless = new AirthingsClient(async (u) => {
      const url = new URL(String(u));
      if (url.pathname === '/v1/token') return jsonRes({ access_token: 'at', expires_in: 3600 });
      if (url.pathname === '/v1/accounts') return jsonRes({ accounts: [{ id: 'acc-1' }] });
      if (url.pathname.endsWith('/devices')) return jsonRes({ devices: [{ serialNumber: '2930111111', name: 'Hall', sensors: [] }] });
      return jsonRes({ data: { time: TIMES.slice(0, 2), co2: [500, 500] }, start: 'a', end: 'b', units: { co2: 'ppm' }, cursor: `c${Math.random()}` });
    }, 'https://api.example', 'https://accounts.example/v1/token');
    expect(await syncAirthingsUser({ store, sources, crypter, client: endless, now: () => env.now }, env.uid)).toBe('error');
    expect(store.conns.get(env.uid)).toMatchObject({ status: 'error', errorCode: 'changed' });
    const daily = await getDailyContext(deps(env), { start_date: '2026-12-13', end_date: '2026-12-15', timezone: 'UTC' });
    expect(daily.other_sources ?? []).toHaveLength(0);
  });

  it('classifies API answers without leaking credentials', async () => {
    const calls: string[] = [];
    const c = new AirthingsClient(async (u) => { calls.push(String(u)); return jsonRes({}, 500); }, 'https://api.example', 'https://accounts.example/v1/token');
    await expect(c.token('id', 'secret')).rejects.toMatchObject({ code: 'server' });
    const err = await c.token('id', 'secret').catch((e: AirthingsError) => e);
    expect(JSON.stringify(err)).not.toContain('secret');
    expect((err as AirthingsError).message).not.toContain('secret');
    const bad = new AirthingsClient(async () => jsonRes({ accounts: 'nope' }), 'https://api.example');
    await expect(bad.accounts('t')).rejects.toMatchObject({ code: 'changed' });
  });
});
