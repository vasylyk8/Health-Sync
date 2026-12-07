import { describe, expect, it } from 'vitest';
import { buildMonthlyReport, iosBucket, monthBounds, previousMonth, protectTable, writeMonthlyReport, type MonthlyReport } from '../../src/analytics/reports.js';
import type { AccessRow, AnalyticsUser } from '../../src/analytics/rollup.js';
import { REPORT_TOOLS } from '../../src/analytics/contract.js';

const NOV = Date.UTC(2026, 10, 10);
const person = (uid: string, extra: Partial<AnalyticsUser> = {}): AnalyticsUser => ({ uid, analytics: { appleLinkedAt: 1, ...(extra.analytics ?? {}) }, ...extra, ...(extra.analytics ? { analytics: { appleLinkedAt: 1, ...extra.analytics } } : {}) });
const call = (uid: string, tool = 'get_workouts', at = NOV, ok = true): AccessRow => ({ uid, provider: 'chatgpt', tool, ok, at });

describe('protectTable', () => {
  it('shows cells of at least 5 and fixed zero cells', () => {
    expect(protectTable({ a: 6, b: 5, c: 0 })).toEqual({ total: 11, cells: { a: 6, b: 5, c: 0 } });
  });
  it('hides a second cell when exactly one is small, so the total cannot reveal it', () => {
    const t = protectTable({ a: 10, b: 6, c: 2, d: 0 });
    expect(t.cells).toEqual({ a: 10, b: null, c: null, d: 0 });
    // The two hidden cells cannot be told apart from the total.
    expect(t.total! - 10).toBe(8);
  });
  it('withholds a table when no cell with people in it can be shown', () => {
    expect(protectTable({ a: 3, b: 3, c: 0 })).toMatchObject({ cells: null, withheld: 'too_many_hidden' });
    expect(protectTable({ answered: 3, not_answered: 11 })).toMatchObject({ cells: null, withheld: 'too_many_hidden' });
    expect(protectTable({ a: 3, b: 3, c: 6 })).toEqual({ total: 12, cells: { a: null, b: null, c: 6 } });
  });
  it('withholds when everyone is in one cell (it would reveal each person) or there are too few people', () => {
    expect(protectTable({ a: 9, b: 0 })).toMatchObject({ total: 9, cells: null, withheld: 'one_group' });
    expect(protectTable({ a: 2, b: 2 })).toEqual({ total: null, cells: null, withheld: 'too_few_people' });
  });
  it('never shows a count from 1 to 4', () => {
    for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) for (let c = 0; c < 6; c++) {
      const t = protectTable({ a, b, c });
      for (const v of Object.values(t.cells ?? {})) expect(v === null || v === 0 || v >= 5).toBe(true);
      // No single hidden cell: the total minus visible cells must never equal exactly one hidden cell's value.
      const hidden = Object.entries(t.cells ?? {}).filter(([, v]) => v === null);
      expect(hidden.length === 1).toBe(false);
    }
  });
});

describe('buildMonthlyReport', () => {
  const users = [
    ...Array.from({ length: 6 }, (_, i) => person(`run${i}`, { profile: { sport: 'running', goal: 'race', noticeVersion: '2026-12', consentAt: 1, updatedAt: 1 }, analytics: { device: { region: 'eu_eea', osMajor: 18, updatedAt: 1 } } })),
    ...Array.from({ length: 5 }, (_, i) => person(`cyc${i}`, { profile: { sport: 'cycling', goal: 'fitness', noticeVersion: '2026-12', consentAt: 1, updatedAt: 1 }, analytics: { device: { region: 'uk', osMajor: 26, updatedAt: 1 } } })),
    person('swim', { profile: { sport: 'swimming', noticeVersion: '2026-12', consentAt: 1, updatedAt: 1 }, analytics: { device: { region: 'other', osMajor: 17, updatedAt: 1 } } }),
    ...Array.from({ length: 5 }, (_, i) => person(`quiet${i}`)),
    person('internal', { analytics: { internal: true } }),
    { uid: 'synthetic-monitor', analytics: { appleLinkedAt: 1 } },
    person('leaving', { deleting: true }),
    { uid: 'install-only' },
  ];
  const access = [
    ...users.map((u) => call(u.uid)),
    ...users.slice(0, 6).map((u) => call(u.uid, 'get_nutrition_log')),
    ...users.slice(0, 6).map((u) => call(u.uid, 'get_workout_route')),
    ...users.slice(0, 6).map((u) => call(u.uid, 'get_recovery')),
    call('cyc0', 'get_recovery'),
    call('swim', 'get_training_load'),
    call('quiet0', 'get_workouts', Date.UTC(2026, 9, 31, 23, 59)), // October: outside the month
    call('late', 'get_workouts', Date.UTC(2026, 11, 1)),
  ];
  const r = buildMonthlyReport(users, access, '2026-11', 42);

  it('counts only real people active in the month', () => {
    expect(r.people).toBe(17);
  });
  it('builds one-way tables with small cells protected', () => {
    expect(r.aboutYou.cells).toEqual({ answered: 12, not_answered: 5 });
    // swimming (1) is hidden, so the smallest shown cell (cycling, 5) is hidden too.
    expect(r.sport.cells).toMatchObject({ running: 6, cycling: null, swimming: null });
    expect(r.goal.cells).toMatchObject({ race: 6, fitness: null, not_given: null });
    expect(r.region.cells).toMatchObject({ eu_eea: 6, uk: 5, not_reported: null, other: null });
  });
  it('reports only allowlisted tools, with small counts hidden', () => {
    expect(Object.keys(r.toolPeople!)).toEqual([...REPORT_TOOLS]);
    expect(r.toolPeople).toMatchObject({ get_workouts: 17, get_recovery: 7, get_training_load: null });
    const text = JSON.stringify(r);
    for (const t of ['get_nutrition_log', 'get_workout_route', 'get_profile', 'get_hourly_series']) expect(text).not.toContain(t);
  });
  it('contains no account identifiers', () => {
    const text = JSON.stringify(r);
    for (const u of users) expect(text).not.toContain(`"${u.uid}"`);
    expect(text).not.toMatch(/run0|cyc0|swim"|quiet0|synthetic/);
  });
  it('withholds everything under 5 people', () => {
    const small = buildMonthlyReport(users.slice(0, 4), access, '2026-11');
    expect(small).toMatchObject({ people: null, toolPeople: null, sport: { cells: null, withheld: 'too_few_people' } });
  });
});

describe('month helpers', () => {
  it('uses whole UTC calendar months', () => {
    expect(monthBounds('2026-12')).toEqual({ start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1) });
    expect(previousMonth(Date.UTC(2027, 0, 1, 5))).toBe('2026-12');
    expect(() => monthBounds('2026-13')).toThrow();
    expect([iosBucket(undefined), iosBucket(16), iosBucket(17), iosBucket(18), iosBucket(26)]).toEqual(['not_reported', 'ios_16_or_older', 'ios_17', 'ios_18', 'ios_26_or_newer']);
  });
});

describe('writeMonthlyReport', () => {
  class Doc { constructor(readonly store: Map<string, unknown>, readonly id: string) {}
    async get() { return { exists: this.store.has(this.id) }; }
    async create(v: unknown) { if (this.store.has(this.id)) throw Object.assign(new Error('exists'), { code: 6 }); this.store.set(this.id, v); } }
  const fake = (store: Map<string, unknown>, users: AnalyticsUser[], access: AccessRow[]) => ({
    collection(name: string) {
      if (name === 'analyticsReports') return { doc: (id: string) => new Doc(store, id) };
      if (name === 'users') return { select: () => ({ get: async () => ({ docs: users.map((u) => ({ id: u.uid, data: () => Object.fromEntries(Object.entries(u).filter(([k]) => k !== 'uid')) })) }) }) };
      if (name === 'accessLog') { const q = { where: () => q, get: async () => ({ docs: access.map((a) => ({ data: () => a })) }) }; return q; }
      throw new Error(name);
    },
  });
  it('writes last month once and never overwrites it, including on a repeated run', async () => {
    const store = new Map<string, unknown>();
    const users = Array.from({ length: 6 }, (_, i) => person(`p${i}`));
    const now = Date.UTC(2026, 11, 1, 5, 13);
    expect(await writeMonthlyReport(fake(store, users, users.map((u) => call(u.uid))) as never, now)).toEqual({ month: '2026-11', written: true });
    const first = store.get('2026-11') as MonthlyReport;
    expect(first.people).toBe(6);
    // A later run with different data leaves the stored month unchanged.
    expect(await writeMonthlyReport(fake(store, [], []) as never, now + 86_400_000)).toEqual({ month: '2026-11', written: false });
    expect(store.get('2026-11')).toBe(first);
  });
});
