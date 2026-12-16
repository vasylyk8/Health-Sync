import type { DuckDBConnection } from '@duckdb/node-api';
import { coverageInfo, parseDate, ToolError, validTz, type CoverageInfo, type QueryDeps } from './context.js';
import type { TypeManifest } from '../store/types.js';
import { categoryOfType } from '../config.js';

/** Common envelope for every tool result. */
export interface ToolResult {
  dataAsOf: string | null;
  complete: boolean;
  coverage: CoverageInfo[];
  notes: string[];
  [key: string]: unknown;
}

export async function rows(c: DuckDBConnection, sql: string): Promise<Record<string, unknown>[]> {
  const r = await c.runAndReadAll(sql);
  return r.getRowObjectsJS().map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) out[k] = typeof v === 'bigint' ? Number(v) : v;
    return out;
  });
}

/** Another service's area (`ext.<provider>.<kind>`, sources/store.ts): its coverage is its own, never Apple Health's. */
const isExt = (type: string) => type.startsWith('ext.');

export function envelope(deps: QueryDeps, mans: [string, TypeManifest | null][], complete: boolean, notes: string[] = []): ToolResult {
  const now = deps.now();
  let reason: QueryDeps['incompleteReason'];
  const coverage = mans.map(([t, m]) => coverageInfo(m, t, now));
  const ext = mans.map(([t]) => isExt(t));
  if (typeof deps.sharedFrom === 'number') {
    const from = new Date(deps.sharedFrom).toISOString();
    // "Fully synced" would read as "everything there is": with limited history it is only everything shared.
    coverage.forEach((item, i) => { if (!ext[i]) { item.sharedFrom = from; item.fullHistorySynced = false; } });
    notes.push(limitedHistoryNote(deps.sharedFrom));
    if (deps.readsFrom !== undefined && deps.readsFrom < deps.sharedFrom) { complete = false; reason = 'limited_history'; }
  }
  if (deps.pendingUploadsDetected) {
    complete = false;
    reason = 'pending_uploads';
    coverage.forEach((item, i) => { if (!ext[i]) { item.fullHistorySynced = false; item.syncedRanges = []; } });
    notes.push('Accepted uploads are still being processed. Results may omit earlier pages; open KROK and wait for sync to finish.');
  }
  // A switched-on group the user does not record (no meals logged, no cycle tracked) is not re-sent while nothing
  // changes, so its last check ages without the data being out of date: when core types are present, only they count.
  // dataAsOf and the "open KROK" advice are about the phone's Apple Health data only.
  const core = mans.map(([t], i) => !ext[i] && categoryOfType(t) === 'core');
  const counts = (i: number) => !ext[i] && (core[i] || !core.some(Boolean));
  const checked = mans.filter((_, i) => counts(i)).map(([, m]) => m?.coverage.checkedAt ?? null).filter((x): x is number => x !== null);
  const asOf = checked.length ? Math.min(...checked) : null;
  if (coverage.some((cv, i) => cv.stale && counts(i))) {
    notes.push('Some of this data was last synced more than a day ago. Suggest the user opens the KROK app on their iPhone to refresh.');
  }
  const isSnapshotArchive = (i: number) => mans[i]![0].startsWith('ext.garmin.');
  const staleServices = coverage.filter((cv, i) => ext[i] && cv.stale && !isSnapshotArchive(i)).map((cv) => cv.type);
  if (staleServices.length) {
    notes.push(`KROK last checked ${staleServices.join(', ')} more than a day ago, so their newest data may be missing. KROK checks connected services by itself; if this persists, the user can reconnect the service in the KROK app.`);
  }
  const staleArchives = coverage.filter((cv, i) => ext[i] && cv.stale && isSnapshotArchive(i)).map((cv) => cv.type);
  if (staleArchives.length) {
    notes.push(`KROK holds a Garmin Connect export archive (${staleArchives.join(', ')}) uploaded over a day ago, so workouts or days after that export are not included until the user imports a newer export in the KROK app.`);
  }
  if (!complete) {
    // Fresh data that still misses the requested range is "range" (hourly or daily window not covering it); "stale" is data last checked over a day ago.
    deps.incompleteReason = reason ?? (coverage.some((cv, i) => cv.stale && counts(i)) ? 'stale' : 'range');
    notes.push('The requested range is not fully synced yet (see coverage). Treat results as partial and tell the user.');
  }
  return { dataAsOf: asOf ? new Date(asOf).toISOString() : null, complete, coverage, notes };
}

/**
 * What the AI is told when Apple Health shares only recent data with KROK (the person chose "Past 30 Days" on iOS 27):
 * missing older data is not evidence of no training, and how the person can share it.
 */
export function limitedHistoryNote(sharedFrom: number): string {
  const date = new Date(sharedFrom).toISOString().slice(0, 10);
  return `Apple Health currently shares only data from ${date} onward with KROK: the user chose "Past 30 Days" instead of "All Recorded Data" when allowing access. ` +
    `Data from before ${date} is missing unless KROK received it earlier, so a gap before that date does not mean no workouts, no activity, zero values or a break ` +
    'in training; say that the older history is not shared. Treat trends, training load and readiness that look back past that date as incomplete. To share ' +
    'the full history, the user opens Settings > Health > Data Access & Devices > KROK and chooses All Recorded Data, then opens the KROK app; older data is ' +
    'then sent automatically.';
}

export interface Range {
  tz: string;
  start: string;
  end: string;
}

export function range(deps: QueryDeps, args: { start_date: string; end_date: string; timezone?: string }): Range {
  const start = parseDate(args.start_date, 'start_date');
  const end = parseDate(args.end_date, 'end_date');
  if (end < start) throw new ToolError('bad_request', 'end_date is before start_date');
  // The local start of the date in the earliest timezone (UTC+14): whether the range reaches before the shared history.
  deps.readsFrom = Date.parse(start + 'T00:00:00Z') - 14 * 3_600_000;
  return { tz: validTz(args.timezone ?? deps.tz), start, end };
}
