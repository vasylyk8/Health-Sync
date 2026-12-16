/**
 * Keeps a user's Airthings indoor-air readings up to date (docs/integrations/plans/airthings.md). Runs only in
 * `airthingsSyncTask` (AIRTHINGS_SA), the only identity that may decrypt the stored client id and secret.
 *
 * - First sync and a weekly full listing: the last 365 days of hourly averages per device (about 2 requests a device).
 * - Routine sync (every 3 hours, polling): the last 4 days (1 request a device). Airthings has no notifications.
 * - Hourly averages become one KROK daily row per local day (the phone's timezone) with each room's metrics under its
 *   own name (map.ts). Every local date in the window is rewritten as one complete row, so a part-day is never mixed
 *   with an older version. A listing that does not finish writes nothing.
 * - Writes through sources/store.ts (`ext.airthings.daily`, label "Airthings"), fenced by connVersion + account generation.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { putRecords, type SourceStoreDeps } from '../sources/store.js';
import { AirthingsClient, AirthingsError, type AirthingsDevice } from './client.js';
import { buildDays, roomLabels, safeTz, type DeviceSeries } from './map.js';
import type { AirthingsConnection, AirthingsStore, AirthingsSyncError, AirthingsSyncGuard } from './store.js';

export const AT_SYNC = {
  historyDays: 365,
  routineDays: 4,
  fullEveryMs: 7 * 86_400_000,
  routineEveryMs: 3 * 3_600_000 - 10 * 60_000,
  maxPagesPerDevice: 10,
  maxDevices: 30,
  leaseMs: 9 * 60_000,
} as const;

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const nextDay = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + DAY).toISOString().slice(0, 10);

function localDay(ms: number, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export interface AtSyncDeps {
  store: AirthingsStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: AirthingsClient;
  now?: () => number;
}

export type AtOutcome = 'ok' | 'skipped' | 'discarded' | 'reconnect' | 'error';

function parseCredentials(raw: string): { clientId: string; clientSecret: string } {
  const j = JSON.parse(raw) as { clientId?: unknown; clientSecret?: unknown };
  if (typeof j.clientId !== 'string' || !j.clientId || typeof j.clientSecret !== 'string' || !j.clientSecret) throw Object.assign(new Error('bad credentials'), { name: 'CryptoError' });
  return { clientId: j.clientId, clientSecret: j.clientSecret };
}

function backoffMs(failures: number, retryAfterSec?: number): number {
  if (retryAfterSec !== undefined) return Math.max(3_600_000, retryAfterSec * 1000);
  return Math.min(360, 5 * 2 ** Math.max(0, failures - 1)) * 60_000;
}

/** Every page of one device's hourly averages over [start, end]; throws when the listing does not finish. */
async function deviceSeries(client: AirthingsClient, token: string, accountId: string, sn: string, label: string, startMs: number, endMs: number): Promise<DeviceSeries | null> {
  const out: DeviceSeries = { label, time: [], columns: {}, units: {} };
  let start = iso(startMs);
  let end = iso(endMs);
  let cursor: string | undefined;
  for (let page = 0; page < AT_SYNC.maxPagesPerDevice; page++) {
    let res;
    try {
      res = await client.samples(token, accountId, sn, start, end, cursor);
    } catch (err) {
      // 403: the device left the account between the list and now: nothing to read for it.
      if (err instanceof AirthingsError && err.code === 'changed' && err.detail === 'samples: 403') return null;
      throw err;
    }
    const before = out.time.length;
    out.time.push(...res.time);
    for (const [k, v] of Object.entries(res.columns)) {
      const col = (out.columns[k] ??= new Array<number | null>(before).fill(null));
      col.push(...v);
    }
    for (const [k, col] of Object.entries(out.columns)) if (!(k in res.columns)) col.push(...new Array<number | null>(res.time.length).fill(null));
    Object.assign(out.units, res.units);
    if (!res.cursor || res.cursor === cursor) return out;
    cursor = res.cursor;
    // Later pages must repeat the first page's fixed start and end.
    start = res.start;
    end = res.end;
  }
  throw new AirthingsError('changed', 'Airthings listing did not finish.', 'samples: truncated');
}

export async function syncAirthingsUser(deps: AtSyncDeps, uid: string): Promise<AtOutcome> {
  const now = (deps.now ?? Date.now)();
  const leased = await deps.store.lease(uid, now, AT_SYNC.leaseMs);
  if (!leased) return 'skipped';
  const { guard, conn, tz: rawTz } = leased;
  const callsBefore = deps.client.calls;
  try {
    const creds = parseCredentials(await deps.crypter.decrypt(uid, conn.credentials!));
    const tz = safeTz(rawTz);
    const { accessToken } = await deps.client.token(creds.clientId, creds.clientSecret);
    const full = !conn.initialDone || !conn.lastFullReconcileAt || now - conn.lastFullReconcileAt >= AT_SYNC.fullEveryMs;
    const wantMs = now - (full ? AT_SYNC.historyDays : AT_SYNC.routineDays) * DAY;
    // Write whole local days only, and read from the noon (UTC) before the first one so its night (from 23:00 the evening before) is complete.
    const fromDay = nextDay(localDay(wantMs, tz));
    const startMs = Math.min(wantMs, Date.parse(`${fromDay}T00:00:00Z`) - 12 * 3_600_000);
    const toDay = localDay(now, tz);

    const devices: { accountId: string; dev: AirthingsDevice }[] = [];
    for (const accountId of await deps.client.accounts(accessToken)) {
      for (const dev of await deps.client.devices(accessToken, accountId)) devices.push({ accountId, dev });
    }
    devices.sort((a, b) => a.dev.serialNumber.localeCompare(b.dev.serialNumber));
    if (devices.length > AT_SYNC.maxDevices) devices.length = AT_SYNC.maxDevices;
    const labels = roomLabels(devices.map((d) => d.dev));

    const series: DeviceSeries[] = [];
    for (const { accountId, dev } of devices) {
      const s = await deviceSeries(deps.client, accessToken, accountId, dev.serialNumber, labels.get(dev.serialNumber)!, startMs, now);
      if (s) series.push(s);
    }

    const { days, skipped } = buildDays(series, tz, fromDay, toDay);
    if (skipped.length) log.warn('airthings items skipped', { uid, job: 'airthingsSync', count: skipped.length, note: skipped.join(',') });
    const present = new Set(days.map((d) => d.day));
    // Dates with nothing any more (a device removed) are removed, but only dates KROK stored before.
    // An answer with no devices or no readings at all is more likely a glitch than a real change: never remove days on it.
    const removedDays = devices.length === 0 || series.length === 0 ? [] : conn.knownDays.filter((d) => d >= fromDay && d <= toDay && !present.has(d));

    const res = await putRecords(deps.sources, {
      uid, provider: 'airthings', label: 'Airthings', connVersion: guard.connVersion, generation: guard.generation,
      days, removedDays: removedDays.length ? removedDays : undefined,
      window: { start: Date.parse(`${fromDay}T00:00:00Z`), end: now },
    });
    if (res.daily === 'discarded') return 'discarded';

    const knownDays = full
      ? [...present].sort()
      : [...new Set([...conn.knownDays.filter((d) => !removedDays.includes(d)), ...present])].sort();
    const ok = await deps.store.update(guard, {
      status: 'ok',
      errorCode: null,
      initialDone: true,
      lastSyncAt: now,
      ...(full ? { lastFullReconcileAt: now } : {}),
      failures: 0,
      notBefore: now + AT_SYNC.routineEveryMs,
      leaseUntil: 0,
      rooms: series.length,
      days: knownDays.length,
      knownDays: knownDays.slice(-800),
    });
    if (!ok) return 'discarded';
    log.info('airthings sync', { uid, result: 'ok', op: full ? 'full' : 'routine', days: days.length, count: series.length, records: deps.client.calls - callsBefore });
    return 'ok';
  } catch (err) {
    const code: AirthingsSyncError = err instanceof AirthingsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (code === 'auth') {
      log.info('airthings needs reconnect', { uid, code });
      // Parked until the user connects again (connect() resets notBefore), so it never crowds the schedule.
      await deps.store.update(guard, { status: 'reconnect', errorCode: code, leaseUntil: 0, lastAttemptAt: now, notBefore: Number.MAX_SAFE_INTEGER }).catch(() => false);
      return 'reconnect';
    }
    const failures = conn.failures + 1;
    const note = err instanceof AirthingsError ? err.detail : undefined;
    if (code === 'changed' || code === 'crypto' || code === 'internal' || failures >= 3) {
      log.warn('airthings problem', { uid, job: 'airthingsSync', check: code, count: failures, note });
    } else {
      log.info('airthings sync failed', { uid, job: 'airthingsSync', code, count: failures });
    }
    await deps.store.update(guard, {
      status: 'error',
      errorCode: code,
      failures,
      notBefore: now + backoffMs(failures, err instanceof AirthingsError ? err.retryAfterSec : undefined),
      leaseUntil: 0,
      lastAttemptAt: now,
    }).catch(() => false);
    return 'error';
  }
}

export type { AirthingsConnection, AirthingsSyncGuard };
