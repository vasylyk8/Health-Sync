/**
 * Daily wellness export to Intervals.icu (docs/integrations/plans/wellness-to-coach-platforms.md).
 *
 * Sends only the metrics the athlete explicitly turned on (resting HR, HRV SDNN, SpO2 — all off by default)
 * from Apple Health's own daily rows (never ext.* provider rows). Maps Apple Health SDNN strictly to
 * Intervals.icu's `hrvSDNN` field (never `hrv`, which is RMSSD). Never sends `null` fields.
 */
import { AccountError } from '../account.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { stableHash } from '../finalsurge/sync.js';
import { IntervalsError, type IntervalsClient, type WellnessPayload } from './client.js';
import {
  canSendWellness,
  DEFAULT_WELLNESS,
  type IntervalsStore,
  type WellnessSettings,
} from './store.js';
import { log } from '../log.js';

const DAY_MS = 86_400_000;
const LOOKBACK_DAYS = 3;
const MAX_SENT_DAYS = 14;

export interface DailyMetricRow {
  day: string;
  m: Record<string, number>;
}

export interface WellnessSyncDeps {
  store: IntervalsStore;
  crypter: Crypter;
  client: IntervalsClient;
  readRecentDaily: (uid: string, fromDay: string, toDay: string, tz: string) => Promise<DailyMetricRow[]>;
  getUserTz?: (uid: string) => Promise<string>;
  now?: () => number;
}

export function localDayInTz(ms: number, tz: string): string {
  try {
    const s = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  } catch { /* fall back to UTC */ }
  return new Date(ms).toISOString().slice(0, 10);
}

export function parseWellnessSettings(value: unknown): WellnessSettings {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  const bool = (k: keyof WellnessSettings) => {
    const x = v[k];
    if (x === undefined) return DEFAULT_WELLNESS[k];
    if (typeof x !== 'boolean') throw bad(`${k} must be a boolean.`);
    return x;
  };
  return { restingHr: bool('restingHr'), hrv: bool('hrv'), spo2: bool('spo2') };
}

export function hasAnyWellnessEnabled(w: WellnessSettings | undefined): boolean {
  return Boolean(w && (w.restingHr || w.hrv || w.spo2));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Builds the Intervals.icu wellness payload for one day.
 * Only includes enabled metrics that exist and fall within physiological bounds. Never includes null.
 */
export function buildWellnessPayload(
  m: Record<string, number>,
  settings: WellnessSettings,
): WellnessPayload | null {
  const out: WellnessPayload = {};
  if (settings.restingHr) {
    const rhr = m.restingHr;
    if (typeof rhr === 'number' && Number.isFinite(rhr) && rhr >= 20 && rhr <= 220) {
      out.restingHR = Math.round(rhr);
    }
  }
  if (settings.hrv) {
    const sdnn = m.hrv;
    if (typeof sdnn === 'number' && Number.isFinite(sdnn) && sdnn >= 1 && sdnn <= 500) {
      out.hrvSDNN = round1(sdnn);
    }
  }
  if (settings.spo2) {
    const spo2 = m.spo2Avg;
    if (typeof spo2 === 'number' && Number.isFinite(spo2) && spo2 >= 50 && spo2 <= 100) {
      out.spO2 = round1(spo2);
    }
  }
  return Object.keys(out).length ? out : null;
}

export async function syncIntervalsWellness(
  deps: WellnessSyncDeps,
  uid: string,
  offered: boolean,
): Promise<{ outcome: 'ok' | 'skipped' | 'reconnect' | 'error'; sent: number }> {
  if (!offered) return { outcome: 'skipped', sent: 0 };
  const now = (deps.now ?? Date.now)();
  const conn = await deps.store.getConnection(uid);
  if (!conn || conn.sample || conn.status === 'reconnect' || conn.status === 'disconnecting' || !conn.token) {
    return { outcome: 'skipped', sent: 0 };
  }
  const settings = conn.wellness ?? DEFAULT_WELLNESS;
  if (!canSendWellness(conn) || !hasAnyWellnessEnabled(settings)) {
    return { outcome: 'skipped', sent: 0 };
  }

  const leased = await deps.store.lease(uid, now, 3 * 60_000);
  if (!leased) return { outcome: 'skipped', sent: 0 };
  const { guard, conn: live } = leased;
  const liveSettings = live.wellness ?? DEFAULT_WELLNESS;
  if (live.sample || live.status === 'reconnect' || live.status === 'disconnecting' || !live.token || !canSendWellness(live) || !hasAnyWellnessEnabled(liveSettings)) {
    await deps.store.update(guard, { leaseUntil: 0 });
    return { outcome: 'skipped', sent: 0 };
  }

  const tz = (await deps.getUserTz?.(uid).catch(() => 'UTC')) || 'UTC';
  const today = localDayInTz(now, tz);
  const fromDay = localDayInTz(now - (LOOKBACK_DAYS - 1) * DAY_MS, tz);

  try {
    const token = await deps.crypter.decrypt(uid, live.token);
    const rows = await deps.readRecentDaily(uid, fromDay, today, tz);
    const prevSent = live.wellnessSent ?? {};
    const nextSent: Record<string, string> = { ...prevSent };
    let sent = 0;

    for (const row of rows) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.day)) continue;
      const payload = buildWellnessPayload(row.m, liveSettings);
      if (!payload) continue;
      const hash = stableHash(payload);
      if (prevSent[row.day] === hash) continue;
      await deps.client.putWellness(token, row.day, payload, today);
      nextSent[row.day] = hash;
      sent++;
    }

    const prunedSent = pruneSentMap(nextSent, MAX_SENT_DAYS);
    await deps.store.update(guard, {
      leaseUntil: 0,
      wellnessSent: prunedSent,
      ...(sent > 0 ? { lastWellnessSyncAt: now } : {}),
    });
    if (sent > 0) log.info('intervals wellness synced', { uid, count: sent });
    return { outcome: 'ok', sent };
  } catch (err) {
    if (err instanceof IntervalsError && (err.code === 'unauthorized' || err.code === 'forbidden')) {
      await deps.store.update(guard, { leaseUntil: 0, status: 'reconnect', errorCode: err.code }).catch(() => false);
      return { outcome: 'reconnect', sent: 0 };
    }
    const code = err instanceof IntervalsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    await deps.store.update(guard, { leaseUntil: 0 }).catch(() => false);
    if (code === 'changed' || code === 'crypto' || code === 'internal') {
      log.warn('intervals problem', { uid, job: 'intervalsWellness', check: code });
    } else {
      log.info('intervals wellness failed', { uid, job: 'intervalsWellness', code });
    }
    return { outcome: 'error', sent: 0 };
  }
}

export function pruneSentMap(map: Record<string, string>, maxDays: number): Record<string, string> {
  const entries = Object.entries(map);
  if (entries.length <= maxDays) return map;
  entries.sort((a, b) => b[0].localeCompare(a[0]));
  return Object.fromEntries(entries.slice(0, maxDays));
}
