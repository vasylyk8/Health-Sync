import { describe, expect, it } from 'vitest';
import { parseProductEvent } from '../../src/analytics/events.js';
import { addNumbers, computeDailyRollups, computeRollups, isInternal, numericContribution, personSince, ROLLUP_WINDOW_DAYS, rollupWindowDays, SENSITIVE_TYPE_LABEL, type AccessRow, type AnalyticsUser, type DailyRollup } from '../../src/analytics/rollup.js';
import type { ProductEvent } from '../../src/analytics/contract.js';

const DAY = 86_400_000;
const at = (day: number, hour = 12) => Date.UTC(2026, 8, 1 + day, hour);

describe('analytics event privacy boundary', () => {
  it('accepts only the documented typed payloads', () => {
    expect(parseProductEvent({ name: 'app_opened', appVersion: '1.2.3' })).toEqual({ name: 'app_opened', appVersion: '1.2.3' });
    expect(parseProductEvent({ name: 'sync_finished', appVersion: '1.2.3', outcome: 'success', durationMs: 1234 })).toEqual({
      name: 'sync_finished', appVersion: '1.2.3', outcome: 'success', durationMs: 1234,
    });
  });

  it.each(['healthValue', 'route', 'workoutCount', 'freeText', 'email', 'connectorUrl', 'toolArguments'])(
    'rejects sensitive or open-ended field %s', (key) => {
      expect(() => parseProductEvent({ name: 'app_opened', [key]: 'secret' })).toThrow('unsupported analytics field');
    },
  );

  it('rejects invalid sync shapes and client timestamps', () => {
    expect(() => parseProductEvent({ name: 'sync_finished', outcome: 'success' })).toThrow('durationMs');
    expect(() => parseProductEvent({ name: 'app_opened', at: at(0) })).toThrow('unsupported analytics field');
  });

  it('accepts a fixed sync error reason only with an error outcome', () => {
    expect(parseProductEvent({ name: 'sync_finished', outcome: 'error', errorKind: 'health_locked', durationMs: 900 }))
      .toEqual({ name: 'sync_finished', outcome: 'error', errorKind: 'health_locked', durationMs: 900 });
    expect(() => parseProductEvent({ name: 'sync_finished', outcome: 'success', errorKind: 'server', durationMs: 1 })).toThrow('errorKind');
    expect(() => parseProductEvent({ name: 'sync_finished', outcome: 'error', errorKind: 'HKError 6: locked', durationMs: 1 })).toThrow('errorKind');
    expect(() => parseProductEvent({ name: 'app_opened', errorKind: 'server' })).toThrow('errorKind');
  });
});

describe('analytics cohort rollups', () => {
  it('computes funnel, activity, provider, reliability, and mature retention without identifiers', () => {
    const users: AnalyticsUser[] = [
      { uid: 'u1', analytics: { firstOpenedAt: at(0), healthConnectStartedAt: at(0), healthConnectedAt: at(0), appleLinkedAt: at(1), firstSyncReadyAt: at(1), assistantConnectedAt: at(2), activatedAt: at(2), activationProvider: 'claude', appVersion: '1.0.0' } },
      { uid: 'u2', analytics: { firstOpenedAt: at(0), healthConnectStartedAt: at(0), appVersion: '1.0.0' } },
      // An old app version that never reported the Health steps, but whose data synced.
      { uid: 'u3', analytics: { firstOpenedAt: at(0), firstSyncReadyAt: at(0), appVersion: '0.9' } },
      { uid: 'deleted', deleting: true, analytics: { firstOpenedAt: at(0), activatedAt: at(0) } },
    ];
    const access: AccessRow[] = [
      { uid: 'u1', provider: 'claude', tool: 'get_workouts', ok: true, at: at(2), ms: 100 },
      { uid: 'u1', provider: 'claude', tool: 'get_workouts', ok: false, at: at(3), ms: 200 },
      { uid: 'u1', provider: 'claude', tool: 'get_workouts', ok: true, at: at(10), ms: 300 },
      { uid: 'u1', provider: 'claude', tool: 'get_workouts', ok: true, at: at(31), ms: 400 },
    ];
    const events: ProductEvent[] = [
      { uid: 'u1', name: 'sync_finished', at: at(3), outcome: 'success', durationMs: 500 },
      { uid: 'u2', name: 'sync_finished', at: at(3), outcome: 'offline', durationMs: 700 },
      { uid: 'u1', name: 'sync_finished', at: at(3), outcome: 'error', errorKind: 'health_locked', durationMs: 50 },
      { uid: 'u2', name: 'sync_finished', at: at(3), outcome: 'error', durationMs: 60 },
    ];
    const rows = computeDailyRollups(users, access, events, at(0), at(40), at(40));
    const first = rows[0]!;
    expect(first.cohort.steps).toMatchObject({ first_opened: 3, health_connect_started: 3, health_connected: 2, first_sync_ready: 2, activated: 1 });
    expect(first.cohort.byAppVersion['1.0.0']?.first_opened).toBe(2);
    expect(first.cohort.byAppVersion['0.9']).toMatchObject({ health_connect_started: 1, health_connected: 1, first_sync_ready: 1 });
    const activated = rows.find((r) => r.date === '2026-09-03')!;
    expect(activated.retention).toEqual({ activated: 1, w1Eligible: 1, w1Retained: 1, w4Eligible: 1, w4Retained: 1 });
    const reliability = rows.find((r) => r.date === '2026-09-04')!;
    expect(reliability.reliability).toMatchObject({ syncAttempts: 4, syncSuccesses: 1, syncFailures: 3, syncErrorKinds: { offline: 1, health_locked: 1, not_reported: 1 } });
    expect(reliability.usage).toMatchObject({ calls: 1, successfulCalls: 0, failedCalls: 1, activeUsers: 0 });
    expect(JSON.stringify(rows)).not.toContain('u1');
  });

  it('excludes immature cohorts from retention denominators', () => {
    const activatedAt = at(0);
    const rows = computeDailyRollups([{ uid: 'u', analytics: { firstOpenedAt: at(0), activatedAt } }], [], [], at(0), at(5), activatedAt + 10 * DAY);
    expect(rows[0]!.retention).toEqual({ activated: 1, w1Eligible: 0, w1Retained: 0, w4Eligible: 0, w4Retained: 0 });
  });
});


describe('analytics rollup window', () => {
  it('is long enough for W4 retention to settle (35 days after activation) before a day is left untouched', () => {
    expect(ROLLUP_WINDOW_DAYS).toBeGreaterThan(35);
  });
});

describe('analytics event fields added for accuracy', () => {
  it('accepts the queue id and delay, the build channel and upload counts', () => {
    expect(parseProductEvent({ name: 'sync_finished', outcome: 'offline', durationMs: 10, uploadedBatches: 0, pendingBatches: 4, eventId: 'A1B2C3D4-0000-4000-8000-000000000000', queuedMs: 3_600_000, channel: 'testflight' }))
      .toEqual({ name: 'sync_finished', outcome: 'offline', durationMs: 10, uploadedBatches: 0, pendingBatches: 4, eventId: 'a1b2c3d4-0000-4000-8000-000000000000', queuedMs: 3_600_000, channel: 'testflight' });
    expect(parseProductEvent({ name: 'account_restored' })).toEqual({ name: 'account_restored' });
  });

  it('rejects out-of-range delays, unknown channels, malformed ids and upload counts on other events', () => {
    expect(() => parseProductEvent({ name: 'app_opened', queuedMs: 8 * DAY })).toThrow('queuedMs');
    expect(() => parseProductEvent({ name: 'app_opened', queuedMs: -1 })).toThrow('queuedMs');
    expect(() => parseProductEvent({ name: 'app_opened', channel: 'beta' })).toThrow('channel');
    expect(() => parseProductEvent({ name: 'app_opened', eventId: 'not-a-uuid' })).toThrow('eventId');
    expect(() => parseProductEvent({ name: 'app_opened', pendingBatches: 1 })).toThrow('sync properties');
  });
});

describe('people-based rollups', () => {
  const NOW = at(40);
  const person = (uid: string, extra: Record<string, unknown> = {}): AnalyticsUser => ({ uid, analytics: { firstOpenedAt: at(30), appleLinkedAt: at(30), channel: 'appstore', ...extra } });

  it('leaves the operator, reviewers, the monitor and development builds out of every number', () => {
    const users: AnalyticsUser[] = [person('real'), person('owner', { internal: true }), person('krok-reviewer-directory'), person('synthetic-monitor'), person('dev', { channel: 'debug' })];
    const access: AccessRow[] = users.map((u) => ({ uid: u.uid, provider: 'claude', tool: 'get_workouts', ok: true, at: at(39) }));
    const { rollups } = computeRollups({ users, access, events: [] }, at(30), NOW, NOW);
    const day30 = rollups[0]!, day39 = rollups.at(-2)!;
    expect(day30.cohort.steps.first_opened).toBe(1);
    expect(day30.people!.new).toBe(1);
    expect(day39.usage).toMatchObject({ calls: 1, internalCalls: 4 });
    expect(day39.people).toMatchObject({ active1d: 1, active7d: 1 });
  });

  it('counts a reinstall that restored an existing account as an install, not a person', () => {
    const users: AnalyticsUser[] = [person('real'), { uid: 'orphan', analytics: { firstOpenedAt: at(35), healthConnectedAt: at(35), restoredAt: at(35) } }];
    const { rollups } = computeRollups({ users, access: [], events: [] }, at(30), NOW, NOW);
    const day35 = rollups.find((r) => r.date === '2026-10-06')!;
    expect(day35.cohort.steps.first_opened).toBe(1);
    expect(day35.cohort.restored).toBe(1);
    expect(rollups.reduce((n, r) => n + r.people!.new, 0)).toBe(1);
  });

  it('counts distinct people over 7 and 28 days, using stored day sets from before the window', () => {
    const users = [person('a'), person('b'), person('old-only')];
    const priorDaySets = [{ date: '2026-09-25', active: ['a'], syncing: [] }, { date: '2026-10-01', active: ['b', 'unknown'], syncing: ['b'] }, { date: '2026-09-01', active: ['old-only'], syncing: [] }];
    const access: AccessRow[] = [{ uid: 'a', provider: 'claude', tool: 'x', ok: true, at: at(39) }];
    const { rollups, daySets } = computeRollups({ users, access, events: [], priorDaySets }, at(39), NOW, NOW);
    const d = rollups[0]!;
    expect(d.people).toMatchObject({ active1d: 1, active7d: 1, active28d: 2, syncing7d: 0 });
    expect(daySets[0]).toMatchObject({ date: '2026-10-10', active: ['a'] });
    expect(JSON.stringify(rollups)).not.toMatch(/"a"|"b"/);
  });

  it('estimates questions from call timing and tracks complete data', () => {
    const t = at(39, 10);
    const access: AccessRow[] = [
      { uid: 'a', provider: 'claude', tool: 'x', ok: true, at: t, complete: true },
      { uid: 'a', provider: 'claude', tool: 'y', ok: true, at: t + 60_000, complete: false },
      { uid: 'a', provider: 'claude', tool: 'z', ok: false, at: t + 10 * 60_000 },
      { uid: 'a', provider: 'claude', tool: 'z', ok: true, at: t + 11 * 60_000, complete: true },
    ];
    const { rollups } = computeRollups({ users: [person('a')], access, events: [] }, at(39), NOW, NOW);
    expect(rollups[0]!.usage).toMatchObject({ questions: 2, questionsAnswered: 1, questionsWithIncompleteData: 1, completeCalls: 2, incompleteCalls: 1 });
  });

  it('checks every processed upload file: records sent vs stored, rejections, and phone-reported uploads', () => {
    const batches = [
      { uid: 'a', at: at(39), state: 'published' as const, counts: { type: 'HKQuantityTypeIdentifierHeartRate', mode: 'anchored', sent: 100, kept: 98, skipped: 2 } },
      { uid: 'a', at: at(39), state: 'rejected' as const, detail: 'every record was invalid (first: hr)' },
      { uid: 'a', at: at(39), state: 'discarded' as const, detail: 'category not enabled' },
    ];
    const events: ProductEvent[] = [{ uid: 'a', name: 'sync_finished', at: at(39), outcome: 'success', durationMs: 1, uploadedBatches: 9, pendingBatches: 2 }];
    const { rollups } = computeRollups({ users: [person('a')], access: [], events, batches }, at(39), NOW, NOW);
    const r = rollups[0]!;
    expect(r.records).toMatchObject({ batches: 3, published: 1, rejected: 1, discarded: 1, sent: 100, kept: 98, skipped: 2, phoneUploaded: 9, accountsWithPending: 1,
      lossByType: { HKQuantityTypeIdentifierHeartRate: { batches: 1, skipped: 2 } }, rejectedReasons: { 'every record was invalid': 1 } });
    expect(r.checks).toEqual(expect.arrayContaining(['records_not_stored', 'batches_rejected', 'uploads_missing']));
    // Uploads of internal accounts are left out of the record check but counted, so costs can be split.
    const withMonitor = computeRollups({ users: [person('a'), { uid: 'synthetic-monitor' }], access: [], events: [], batches: [...batches, { uid: 'synthetic-monitor', at: at(39), state: 'published' as const }] }, at(39), NOW, NOW).rollups[0]!;
    expect(withMonitor.records).toMatchObject({ batches: 3, internalBatches: 1 });
    // A sensitive-category type is never named.
    const cycle = computeRollups({ users: [person('a')], access: [], events: [], batches: [{ uid: 'a', at: at(39), state: 'published', counts: { type: '_daily_cycle', mode: 'anchored', sent: 3, kept: 2, skipped: 1 } }] }, at(39), NOW, NOW).rollups[0]!;
    expect(Object.keys(cycle.records!.lossByType)).toEqual([SENSITIVE_TYPE_LABEL]);
    expect(JSON.stringify(cycle)).not.toMatch(/cycle/);
  });

  it('snapshots stored data, withholds small type groups and flags accounts past the deletion date', () => {
    const users: AnalyticsUser[] = [{ ...person('a'), lastVisibleAt: NOW }, { ...person('old'), lastVisibleAt: NOW - 400 * DAY }, { uid: 'anon', analytics: { firstOpenedAt: at(30) }, lastVisibleAt: NOW }];
    const manifests = [
      { uid: 'a', type: 'T1', records: 10, bytes: 100, caughtUp: true, checkedAt: NOW },
      { uid: 'old', type: 'T1', records: 5, bytes: 50, caughtUp: false, checkedAt: NOW - 400 * DAY },
      { uid: 'anon', type: 'T2', records: 1, bytes: 1, caughtUp: true, checkedAt: NOW },
    ];
    const { rollups } = computeRollups({ users, access: [], events: [], manifests, workoutData: [{ uid: 'a', bytes: 7 }] }, at(39), NOW, NOW);
    const s = rollups.at(-1)!.stored!;
    expect(s).toMatchObject({ accounts: 3, people: 2, nonPeopleWithData: 1, bytes: 151, workoutRawBytes: 7, recordsReceived: 16, types: 2, fullySynced: 2, catchingUp: 1, notSyncing7d: 1, pastDeletionDate: 1 });
    expect(Object.keys(s.byType)).toEqual(['other']);
    expect(rollups.at(-1)!.checks).toContain('past_deletion_date');
  });

  it('counts an account as synced when its core data was checked in the last day, though statistics types never become "caught up"', () => {
    const users: AnalyticsUser[] = [{ ...person('a'), lastVisibleAt: NOW }, { ...person('b'), lastVisibleAt: NOW }, { ...person('c'), lastVisibleAt: NOW }];
    const manifests = [
      { uid: 'a', type: '_daily', records: 10, bytes: 100, caughtUp: false, checkedAt: NOW - 3 * 3_600_000 },
      { uid: 'a', type: '_daily_nutrition', records: 1, bytes: 10, caughtUp: false, checkedAt: NOW - 300 * 3_600_000 },
      { uid: 'b', type: '_daily', records: 10, bytes: 100, caughtUp: false, checkedAt: NOW - 30 * 3_600_000 },
      { uid: 'c', type: '_daily', records: 10, bytes: 100, caughtUp: false, checkedAt: NOW - 9 * DAY },
    ];
    const s = computeRollups({ users, access: [], events: [], manifests, workoutData: [] }, at(39), NOW, NOW).rollups.at(-1)!.stored!;
    // a: core data checked 3 hours ago (old nutrition check does not matter); b: 30 hours ago; c: 9 days ago.
    expect(s).toMatchObject({ fullySynced: 1, catchingUp: 2, notSyncing7d: 1 });
  });

  it('adds the identifier-free contribution of deleted accounts back, so history does not shift', () => {
    const users = [person('a'), person('gone')];
    const access: AccessRow[] = [{ uid: 'gone', provider: 'claude', tool: 'x', ok: true, at: at(39), ms: 50 }];
    const before = computeRollups({ users, access, events: [] }, at(30), NOW, NOW).rollups;
    // Compute what "gone" adds alone, store it the way the deletion does (arrays as index maps), then drop the account.
    const alone = computeRollups({ users: [users[1]!], access, events: [] }, at(30), NOW, NOW).rollups;
    const adjustments = Object.fromEntries(alone.map((r) => [r.date, numericContribution(r)]).filter(([, c]) => c));
    const after = computeRollups({ users: [users[0]!], access: [], events: [], adjustments }, at(30), NOW, NOW).rollups;
    const strip = (rs: DailyRollup[]) => rs.map(({ generatedAt: _g, checks: _c, ...r }) => r);
    expect(strip(after)).toEqual(strip(before));
    expect(addNumbers({ a: [1, 2], b: { c: 1 } }, { a: { 1: 3 }, b: { c: 2, d: 1 } })).toEqual({ a: [1, 5], b: { c: 3, d: 1 } });
  });

  it('works out when an account became a person', () => {
    expect(personSince({ analytics: { firstOpenedAt: 1 } })).toBeNull();
    expect(personSince({ analytics: { appleLinkedAt: 9, activatedAt: 5 } })).toBe(5);
    expect(personSince({ analytics: { appleLinkedAt: 9, restoredAt: 9 } })).toBeNull();
    expect(isInternal({ uid: 'x', analytics: { channel: 'debug' } })).toBe(true);
  });
});

describe('hourly rollup window', () => {
  it('reads today only, except 00:07 (finishes yesterday) and 03:07 (the full window)', () => {
    expect(rollupWindowDays(0)).toBe(2);
    expect(rollupWindowDays(3)).toBe(ROLLUP_WINDOW_DAYS);
    for (const h of [1, 2, 4, 12, 23]) expect(rollupWindowDays(h)).toBe(1);
  });
});
