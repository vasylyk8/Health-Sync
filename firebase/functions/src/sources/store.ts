/**
 * Storage for data KROK reads from another service (Polar, Concept2...), kept apart from Apple Health.
 * docs/DATA_CONTRACT.md, "Other sources".
 *
 * Each provider has its own types (`ext.<provider>.workout`, `ext.<provider>.daily`) in the ordinary Parquet store.
 * The phone can't write them (upload types are a fixed list), and the phone's jobs never touch them: its reconcile
 * only runs for its own types, compaction keeps the latest version of each row within one type, a consent-category
 * switch deletes only the phone's types, and the legacy cleanup keeps everything starting with `ext.`.
 *
 * Every write is one publish that checks the account's generation and deleting flag and the connection's
 * `connVersion`, so nothing survives a disconnect, reconnect or account deletion that started meanwhile. Files sit in a
 * folder per connection (`c{connVersion}`), so the purge of an old connection never reaches a newer one's files.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Row } from '../ingest/batch.js';
import { monthKey } from '../ingest/batch.js';
import { COMPACT_THRESHOLD } from '../ingest/ingest.js';
import { idsToParquet, rowsToParquet, withDuck } from '../query/duck.js';
import { addInterval, type BlobStore, type FileRef, type MetaStore, type TypeManifest } from '../store/types.js';
import { log } from '../log.js';

export const EXT_PREFIX = 'ext.';
export type SourceKind = 'workout' | 'daily';
const KINDS: readonly SourceKind[] = ['workout', 'daily'];
/** Provider slugs: lowercase letters and digits (they appear in type names, paths and row ids). */
const PROVIDER_RE = /^[a-z][a-z0-9]{1,30}$/;

export const extType = (provider: string, kind: SourceKind) => `${EXT_PREFIX}${provider}.${kind}`;
export const isExtType = (type: string) => type.startsWith(EXT_PREFIX);

export function parseExtType(type: string): { provider: string; kind: SourceKind } | null {
  const m = /^ext\.([a-z][a-z0-9]{1,30})\.([a-z]+)$/.exec(type);
  return m && (KINDS as readonly string[]).includes(m[2]!) ? { provider: m[1]!, kind: m[2] as SourceKind } : null;
}

/** Row id of a provider's workout (`<provider>:<provider's own id>`); never looks like an Apple Health UUID. */
export const extWorkoutId = (provider: string, providerId: string) => `${provider}:${providerId}`;
export const EXT_ID_RE = /^([a-z][a-z0-9]{1,30}):([0-9A-Za-z._-]{1,64})$/;

/** Folder of one connection's files of one type. */
export const connPrefix = (uid: string, provider: string, kind: SourceKind, connVersion: number) => `data/${uid}/${extType(provider, kind)}/c${connVersion}/`;

/**
 * One workout from a service, with Apple Health's summary keys and units (`dur` seconds, `dist` metres, `en` active
 * kcal, `hrAvg`/`hrMax` bpm). `actName` is the closest Apple activity name (for duplicates and the activity filter);
 * `sport` keeps the service's own name. Each provider's build documents its field mapping in docs/DATA_CONTRACT.md.
 */
export interface SourceWorkout {
  /** The service's own id (edits replace the row with the same id). */
  providerId: string;
  /** Start and end, epoch ms. */
  s: number;
  e: number;
  actName: string;
  sport: string;
  dur?: number | null;
  dist?: number | null;
  en?: number | null;
  hrAvg?: number | null;
  hrMax?: number | null;
  /** IANA timezone of the workout, when the service gives it. */
  tz?: string | null;
  /** The recording device as the service names it (e.g. "Polar Vantage V3"). */
  device?: string | null;
  /** Laps or splits as the service gives them (its own keys; units in the key names). */
  laps?: Record<string, unknown>[];
  /** Strength sets: exercise, set type, reps, weightKg, durationSec, distanceM, rpe (what the service has). */
  sets?: Record<string, unknown>[];
  /** The service's own scores (training load, recovery...), under its own names with the unit in the name. */
  metrics?: Record<string, number | string | boolean | null>;
}

/** One local calendar day of a service's daily values (KROK's metric names where meaning and unit are identical). */
export interface SourceDay {
  /** YYYY-MM-DD; a night's sleep is dated by the morning it ends. */
  day: string;
  m: Record<string, number | string | boolean | null>;
}

export interface SourceStoreDeps {
  meta: MetaStore;
  data: BlobStore;
  now: () => number;
}

export interface PutArgs {
  uid: string;
  provider: string;
  /** Display name for every row's source (e.g. "Polar"). */
  label: string;
  /** The connection the sync read with (users/{uid}/integrations/{provider}.connVersion). */
  connVersion: number;
  /** The account generation the sync started under. */
  generation: number;
  workouts?: SourceWorkout[];
  days?: SourceDay[];
  /** Workouts gone at the service (its own ids). */
  removedIds?: string[];
  /** Daily rows gone at the service (local dates YYYY-MM-DD whose metrics all disappeared). */
  removedDays?: string[];
  /** Time range (epoch ms) the sync listed completely; becomes the type's coverage. */
  window?: { start: number; end: number };
}

const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

function workoutRow(a: PutArgs, w: SourceWorkout, seq: number, batch: string): Row {
  const extra = clean({
    provider: a.provider, providerId: w.providerId, sport: w.sport, actName: w.actName,
    dur: w.dur, dist: w.dist, en: w.en, hrAvg: w.hrAvg, hrMax: w.hrMax,
    laps: w.laps?.length ? w.laps : undefined, sets: w.sets?.length ? w.sets : undefined,
    metrics: w.metrics && Object.keys(w.metrics).length ? w.metrics : undefined,
  });
  return {
    k: 'w', id: extWorkoutId(a.provider, w.providerId), s: w.s, e: w.e, v: null, v2: null, v3: null, c: null, u: null, agg: null,
    src: a.label, bid: null, dev: w.device ?? null, tz: w.tz ?? null, extra: JSON.stringify(extra), seq, batch, rid: null,
  };
}

function dayRow(a: PutArgs, d: SourceDay, seq: number, batch: string): Row {
  const s = Date.parse(d.day + 'T00:00:00Z');
  return { k: 'day', id: d.day, s, e: s + 86_400_000, v: null, v2: null, v3: null, c: null, u: null, agg: null, src: a.label, bid: null, dev: null, tz: null, extra: JSON.stringify({ m: d.m }), seq, batch, rid: null };
}

export class SourceStoreError extends Error {}

/**
 * Writes one sync's records of one service. Returns 'discarded' when the connection, the account or a newer
 * connection's data changed meanwhile; then nothing it wrote is kept.
 */
export async function putRecords(deps: SourceStoreDeps, a: PutArgs): Promise<Record<SourceKind, 'published' | 'duplicate' | 'discarded' | 'empty'>> {
  if (!PROVIDER_RE.test(a.provider)) throw new SourceStoreError(`bad provider slug "${a.provider}"`);
  if (!Number.isInteger(a.connVersion) || a.connVersion < 1) throw new SourceStoreError('connVersion must be a positive integer');
  for (const w of a.workouts ?? []) {
    if (!EXT_ID_RE.test(extWorkoutId(a.provider, w.providerId))) throw new SourceStoreError('bad provider workout id');
    if (!(Number.isFinite(w.s) && Number.isFinite(w.e) && w.e >= w.s)) throw new SourceStoreError('workout start/end invalid');
  }
  for (const d of a.days ?? []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.day) || Number.isNaN(Date.parse(d.day + 'T00:00:00Z'))) throw new SourceStoreError('bad day');
  }
  for (const day of a.removedDays ?? []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day + 'T00:00:00Z'))) throw new SourceStoreError('bad removed day');
  }
  const seq = deps.now();
  const out = {} as Record<SourceKind, 'published' | 'duplicate' | 'discarded' | 'empty'>;
  const plan: [SourceKind, Row[], string[]][] = [
    ['workout', [], (a.removedIds ?? []).map((id) => extWorkoutId(a.provider, id))],
    ['daily', [], a.removedDays ?? []],
  ];
  for (const [kind, rows, tomb] of plan) {
    // Only what this sync read: a daily-only sync does not mark workouts as checked, and the other way round.
    const covered = kind === 'workout'
      ? a.workouts !== undefined || a.removedIds !== undefined
      : a.days !== undefined || a.removedDays !== undefined;
    if (!covered) {
      out[kind] = 'empty';
      continue;
    }
    const batch = `ext-${a.provider}-${kind}-${randomUUID()}`;
    if (kind === 'workout') rows.push(...(a.workouts ?? []).map((w) => workoutRow(a, w, seq, batch)));
    else rows.push(...(a.days ?? []).map((d) => dayRow(a, d, seq, batch)));
    out[kind] = await putKind(deps, a, kind, rows, tomb, batch);
  }
  return out;
}

async function putKind(deps: SourceStoreDeps, a: PutArgs, kind: SourceKind, rows: Row[], tomb: string[], batch: string) {
  const type = extType(a.provider, kind);
  const prefix = connPrefix(a.uid, a.provider, kind, a.connVersion);
  const written: Record<string, FileRef> = {};
  const byMonth = new Map<string, Row[]>();
  for (const r of rows) byMonth.set(monthKey(r.s), [...(byMonth.get(monthKey(r.s)) ?? []), r]);
  await withDuck(async (c, dir) => {
    let i = 0;
    for (const [month, list] of byMonth) {
      const local = await rowsToParquet(c, dir, list, `p${i++}`);
      const bytes = await readFile(local);
      const path = `${prefix}${month}/${batch}.parquet`;
      await deps.data.write(path, bytes);
      written[month] = { path, bytes: bytes.length };
    }
    if (tomb.length) {
      const local = await idsToParquet(c, dir, tomb, 'tomb');
      const bytes = await readFile(local);
      const path = `${prefix}_tombstones/${batch}.parquet`;
      await deps.data.write(path, bytes);
      written._tombstones = { path, bytes: bytes.length };
    }
  }, { memoryLimit: '384MB' });
  const now = deps.now();
  const span = rows.length ? { start: Math.min(...rows.map((r) => r.s)), end: Math.max(...rows.map((r) => r.s)) } : null;
  const result = await deps.meta.publish({
    uid: a.uid, type, batchId: batch, generation: a.generation,
    connection: { provider: a.provider, connVersion: a.connVersion },
    mutate: (man) => applySourceWrite(man, written, rows.length, span, a.window ?? null, now),
  });
  if (result === 'discarded') await Promise.all(Object.values(written).map((f) => deps.data.delete(f.path).catch(() => undefined)));
  log.info('source records written', { uid: a.uid, provider: a.provider, kind, result, records: rows.length, removed: tomb.length });
  return result;
}

/** Pure manifest update for one write (exported for tests). */
export function applySourceWrite(man: TypeManifest, written: Record<string, FileRef>, records: number, span: { start: number; end: number } | null, window: { start: number; end: number } | null, now: number): TypeManifest {
  const files = { ...man.files };
  for (const [partition, ref] of Object.entries(written)) {
    const list = files[partition] ?? [];
    if (!list.some((f) => f.path === ref.path)) files[partition] = [...list, ref];
  }
  const cov = { ...man.coverage };
  if (window) cov.intervals = addInterval(cov.intervals, [window.start, window.end]);
  if (span) {
    cov.earliest = cov.earliest === null ? span.start : Math.min(cov.earliest, span.start);
    cov.latest = cov.latest === null ? span.end : Math.max(cov.latest, span.end);
  }
  cov.checkedAt = Math.max(cov.checkedAt ?? 0, now);
  cov.visibleAt = now;
  return {
    ...man, version: man.version + 1, files, coverage: cov, records: man.records + records,
    fragmented: Object.entries(files).some(([k, f]) => k !== '_tombstones' && f.length > COMPACT_THRESHOLD),
  };
}

/**
 * Deletes everything one connection of a service stored (and anything of older connections). A newer connection that
 * published meanwhile keeps its data. Idempotent. Account deletion removes all of data/{uid}/ and users/{uid}/ anyway.
 */
export async function purgeProvider(deps: Pick<SourceStoreDeps, 'meta' | 'data'>, uid: string, provider: string, connVersion: number): Promise<void> {
  if (!PROVIDER_RE.test(provider)) throw new SourceStoreError(`bad provider slug "${provider}"`);
  for (const kind of KINDS) {
    const type = extType(provider, kind);
    await deps.meta.deleteManifestUpTo(uid, type, connVersion);
    const names = await deps.data.list(`data/${uid}/${type}/`);
    const folders = new Set(names.map((n) => /\/c(\d+)\//.exec(n.slice(`data/${uid}/${type}`.length))?.[1]).filter((v): v is string => !!v).map(Number));
    for (const v of folders) if (v <= connVersion) await deps.data.deletePrefix(connPrefix(uid, provider, kind, v));
  }
  log.info('source data purged', { uid, provider });
}

/** The services with stored data for this account (one manifest listing). */
export async function storedSources(meta: MetaStore, uid: string): Promise<{ provider: string; kind: SourceKind; man: TypeManifest }[]> {
  return (await meta.listManifests(uid)).flatMap((man) => {
    const t = parseExtType(man.type);
    return t ? [{ ...t, man }] : [];
  });
}
