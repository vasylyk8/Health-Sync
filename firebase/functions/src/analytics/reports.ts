import type { Firestore } from 'firebase-admin/firestore';
import { PROFILE_GOALS, PROFILE_SPORTS, REGION_BUCKETS, REPORT_TOOLS } from './contract.js';
import { MIN_GROUP, isInternal, loadUsers, personSince, type AccessRow, type AnalyticsUser } from './rollup.js';

/**
 * Fixed monthly reports (analyticsReports/{YYYY-MM}). One immutable snapshot per calendar month: written once, never
 * rerun or overwritten, so two releases can never be subtracted to reveal one person's change. One-way tables only.
 */
export const REPORT_VERSION = 1;
export const IOS_BUCKETS = ['ios_16_or_older', 'ios_17', 'ios_18', 'ios_26_or_newer', 'not_reported'] as const;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A one-way table. `cells` holds every fixed category; a hidden cell is null. A withheld table has `cells: null`. */
export interface ReportTable { total: number | null; cells: Record<string, number | null> | null; withheld?: 'too_few_people' | 'too_many_hidden' | 'one_group' }
export interface MonthlyReport {
  month: string;
  version: number;
  generatedAt: number;
  /** People with at least one successful KROK data tool call in the month (null and everything withheld when under MIN_GROUP). */
  people: number | null;
  aboutYou: ReportTable;
  sport: ReportTable;
  goal: ReportTable;
  region: ReportTable;
  ios: ReportTable;
  /** Distinct people per allowlisted tool (not a partition: one person can use many tools). */
  toolPeople: Record<string, number | null> | null;
}

export function monthBounds(month: string): { start: number; end: number } {
  if (!MONTH_RE.test(month)) throw new Error('month must be YYYY-MM');
  const [y, m] = month.split('-').map(Number) as [number, number];
  return { start: Date.UTC(y, m - 1, 1), end: Date.UTC(y, m, 1) };
}

export function previousMonth(now: number): string {
  const d = new Date(now);
  const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function iosBucket(osMajor: number | undefined): (typeof IOS_BUCKETS)[number] {
  if (typeof osMajor !== 'number') return 'not_reported';
  if (osMajor <= 16) return 'ios_16_or_older';
  if (osMajor === 17) return 'ios_17';
  if (osMajor <= 25) return 'ios_18';
  return 'ios_26_or_newer';
}

/**
 * Disclosure control for one partition table (every person in exactly one cell):
 * counts from 1 to MIN_GROUP-1 are hidden; if exactly one cell is hidden, the smallest cell of at least MIN_GROUP is
 * hidden too (otherwise the total would reveal it); the table is withheld when its total is under MIN_GROUP, when no cell
 * with people in it can be shown, or when everyone falls into a single cell (that reveals each person's answer).
 */
export function protectTable(counts: Record<string, number>): ReportTable {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total < MIN_GROUP) return { total: null, cells: null, withheld: 'too_few_people' };
  if (Object.values(counts).some((c) => c === total)) return { total, cells: null, withheld: 'one_group' };
  const hidden = new Set(Object.keys(counts).filter((k) => counts[k]! > 0 && counts[k]! < MIN_GROUP));
  if (hidden.size === 1) {
    const partner = Object.keys(counts).filter((k) => counts[k]! >= MIN_GROUP).sort((a, b) => counts[a]! - counts[b]! || a.localeCompare(b))[0];
    if (!partner) return { total, cells: null, withheld: 'too_many_hidden' };
    hidden.add(partner);
  }
  const shown = Object.keys(counts).filter((k) => counts[k]! > 0 && !hidden.has(k)).length;
  if (shown === 0) return { total, cells: null, withheld: 'too_many_hidden' };
  return { total, cells: Object.fromEntries(Object.keys(counts).map((k) => [k, hidden.has(k) ? null : counts[k]!])) };
}

const tally = (keys: readonly string[], values: string[]) => {
  const out = Object.fromEntries(keys.map((k) => [k, 0])) as Record<string, number>;
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
};

/** Pure: builds one month's report. Identifiers never leave this function. */
export function buildMonthlyReport(users: AnalyticsUser[], access: AccessRow[], month: string, generatedAt = Date.now()): MonthlyReport {
  const { start, end } = monthBounds(month);
  const byUid = new Map(users.map((u) => [u.uid, u]));
  const eligible = (uid: string) => {
    const u = byUid.get(uid);
    return !!u && !u.deleting && !isInternal(u) && personSince(u) !== null;
  };
  const people = new Set<string>();
  const toolUsers = new Map<string, Set<string>>();
  const reportTools = new Set<string>(REPORT_TOOLS);
  for (const row of access) {
    if (!row.ok || row.at < start || row.at >= end || !eligible(row.uid)) continue;
    people.add(row.uid);
    if (reportTools.has(row.tool)) { const s = toolUsers.get(row.tool) ?? new Set<string>(); s.add(row.uid); toolUsers.set(row.tool, s); }
  }
  const group = [...people].map((uid) => byUid.get(uid)!);
  const base = { month, version: REPORT_VERSION, generatedAt };
  const none: ReportTable = { total: null, cells: null, withheld: 'too_few_people' };
  if (group.length < MIN_GROUP) return { ...base, people: null, aboutYou: none, sport: none, goal: none, region: none, ios: none, toolPeople: null };
  const answered = group.filter((u) => u.profile);
  return {
    ...base,
    people: group.length,
    aboutYou: protectTable({ answered: answered.length, not_answered: group.length - answered.length }),
    sport: protectTable(tally([...PROFILE_SPORTS, 'not_given'], answered.map((u) => u.profile!.sport ?? 'not_given'))),
    goal: protectTable(tally([...PROFILE_GOALS, 'not_given'], answered.map((u) => u.profile!.goal ?? 'not_given'))),
    region: protectTable(tally([...REGION_BUCKETS, 'not_reported'], group.map((u) => u.analytics?.device?.region ?? 'not_reported'))),
    ios: protectTable(tally(IOS_BUCKETS, group.map((u) => iosBucket(u.analytics?.device?.osMajor)))),
    toolPeople: Object.fromEntries(REPORT_TOOLS.map((t) => { const n = toolUsers.get(t)?.size ?? 0; return [t, n >= MIN_GROUP ? n : null]; })),
  };
}

/**
 * Writes last month's report if it does not exist yet. Runs daily so a failed run is retried; the first successful run
 * wins and later runs never change it (create fails on an existing document).
 */
export async function writeMonthlyReport(db: Firestore, now = Date.now()): Promise<{ month: string; written: boolean }> {
  const month = previousMonth(now);
  const ref = db.collection('analyticsReports').doc(month);
  if ((await ref.get()).exists) return { month, written: false };
  const { start, end } = monthBounds(month);
  const [users, accessSnap] = await Promise.all([loadUsers(db), db.collection('accessLog').where('at', '>=', start).where('at', '<', end).get()]);
  const report = buildMonthlyReport(users, accessSnap.docs.map((d) => d.data() as AccessRow), month, now);
  try { await ref.create(report); }
  catch (err) { if ((err as { code?: number | string }).code === 6 || (err as { code?: string }).code === 'already-exists') return { month, written: false }; throw err; }
  return { month, written: true };
}
