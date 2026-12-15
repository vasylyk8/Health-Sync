/**
 * Reading another service's area (sources/store.ts) next to Apple Health. Apple Health stays the default; a service's
 * rows keep their own source label and are never merged into Apple Health values. docs/DATA_CONTRACT.md, "Other sources".
 */
import type { DuckDBConnection } from '@duckdb/node-api';
import { extType, storedSources, type SourceKind } from '../sources/store.js';
import type { TypeManifest } from '../store/types.js';
import { isComplete, loadType, type QueryDeps } from './context.js';

/** Services with stored data of this kind (one manifest listing per tool call). */
export async function sourcesOf(deps: QueryDeps, kind: SourceKind): Promise<{ provider: string; type: string }[]> {
  deps.sources ??= storedSources(deps.meta, deps.uid);
  return (await deps.sources).filter((s) => s.kind === kind).map((s) => ({ provider: s.provider, type: extType(s.provider, kind) }));
}

/**
 * Adds every service's rows of `kind` to table `alias` (already created by loadType for Apple Health, same row shape).
 * Returns each service's manifest for the coverage.
 */
export async function addSourceRows(c: DuckDBConnection, dir: string, deps: QueryDeps, kind: SourceKind, range: [number, number] | 'all', alias: string, budget: { bytes: number }): Promise<[string, TypeManifest | null][]> {
  const out: [string, TypeManifest | null][] = [];
  let i = 0;
  for (const { type } of await sourcesOf(deps, kind)) {
    const tmp = `${alias}_src${i++}`;
    // Workouts: every month, so the latest version wins even when a service moved a workout's start into another
    // month (its older version stays in the old month's files). Callers filter by time. Days never move.
    const man = await loadType(c, dir, deps, type, kind === 'workout' ? 'all' : range, tmp, { what: 'raw', budget });
    await c.run(`INSERT INTO ${alias} BY NAME SELECT * FROM ${tmp}`);
    out.push([type, man]);
  }
  return out;
}

/** Every service in the range was checked completely and recently. */
export const sourcesComplete = (mans: [string, TypeManifest | null][], start: number, end: number, now: number) =>
  mans.every(([, m]) => isComplete(m, start, end, now));

/** Rows read by KROK directly from a service carry `extra.provider`. */
export const isServiceRow = (extra: Record<string, unknown>) => typeof extra.provider === 'string';

export const SERVICE_NOTE = 'Workouts with source_kind "service" were read by KROK directly from that service, not from Apple Health. Their values are the service\'s own and are never added to Apple Health values.';
