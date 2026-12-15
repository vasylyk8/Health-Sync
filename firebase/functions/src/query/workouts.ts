import { DUPLICATE_NOTE, duplicateOf, extrasOf, recordingOf } from './dedupe.js';
import type { DuckDBConnection } from '@duckdb/node-api';
import { join } from 'node:path';
import { LIMITS } from '../config.js';
import { DAILY_TYPE, WORKOUT_TYPE } from '../ingest/batch.js';
import type { StreamInfo, WorkoutDataDoc } from '../store/types.js';
import {
  bestEfforts, distanceFromIncrements, elevationProfile, EVENT_NAMES, heartRateDrift, heartRateZones, movingMs, pausesFromEvents,
  round, routeDistance, splits, thin, trimRouteIndexes, weightReadings, zoneBounds, type DistSeries, type Pause, type RoutePoints, type WorkoutEvent,
} from './calc.js';
import { envelope, range, rows, type ToolResult } from './common.js';
import { isComplete, loadType, localRangeToUtc, roughUtcRange, ToolError, validTz, type QueryDeps } from './context.js';
import { lit, withDuck } from './duck.js';
import { dailyMaps, enabledCategories } from './health.js';
import { findWorkout, SELECT_W, toWorkoutRow, type WorkoutRow } from './lookup.js';
import { readinessHint } from './race.js';
import { addSourceRows, isServiceRow, SERVICE_NOTE, sourcesComplete } from './sources.js';
import { EXT_ID_RE } from '../sources/store.js';

const MAX_LIST = 300;
const DAY_MS = 86_400_000;
const DEFAULT_POINTS = 300;
const MAX_POINTS = 1000;
/** Metres hidden at each end of a route unless the user explicitly asks for it. */
export const ROUTE_TRIM_M = 300;

/** Apple's cumulative distance types, in the order we prefer them as the distance source. */
const DISTANCE_STREAMS = [
  'DistanceWalkingRunning', 'DistanceCycling', 'DistanceSwimming', 'DistanceRowing', 'DistancePaddleSports',
  'DistanceSkatingSports', 'DistanceCrossCountrySkiing', 'DistanceDownhillSnowSports', 'DistanceWheelchair',
];

const STREAM_ALIASES: Record<string, string> = { hr: 'HeartRate', heartrate: 'HeartRate', pulse: 'HeartRate', gps: 'route', route: 'route', location: 'route', energy: 'ActiveEnergyBurned', calories: 'ActiveEnergyBurned' };

// ---------------------------------------------------------------------------------------------
// Loading

export interface LoadedStream {
  name: string;
  unit: string | null;
  t: number[];
  cols: Record<string, (number | null)[]>;
  info: StreamInfo;
}

function resolveStreamName(doc: WorkoutDataDoc, name: string): string {
  const q = name.trim();
  const lower = q.toLowerCase().replace(/[\s_-]+/g, '');
  const names = Object.keys(doc.streams);
  const hit = names.find((n) => n === q) ?? names.find((n) => n.toLowerCase() === lower) ?? (STREAM_ALIASES[lower] && names.find((n) => n === STREAM_ALIASES[lower]));
  if (!hit) {
    throw new ToolError('not_found', `This workout has no raw "${name}" data. Available streams: ${names.length ? names.join(', ') : 'none yet'}.`);
  }
  return hit;
}

export async function loadStream(c: DuckDBConnection, dir: string, deps: QueryDeps, doc: WorkoutDataDoc, name: string, budget: { bytes: number }): Promise<LoadedStream> {
  const info = doc.streams[name]!;
  budget.bytes += info.files.reduce((n, f) => n + f.bytes, 0);
  if (budget.bytes > LIMITS.maxScanBytes) throw new ToolError('too_large', 'That workout stream is too large to read at once.');
  const local = await Promise.all(info.files.map(async (f, i) => {
    const p = join(dir, `${name}_${i}.parquet`);
    await deps.data.download(f.path, p);
    return p;
  }));
  // Integer columns (FileRef.scale) are divided back to their real values; only the needed columns are selected.
  const selects = info.files.map((f, i) => {
    const cols = info.cols.map((col) => {
      const m = f.scale?.[col];
      return m === undefined ? col : `CAST(${col} AS DOUBLE) / ${m}.0 AS ${col}`;
    });
    return `SELECT t${cols.length ? ', ' : ''}${cols.join(', ')} FROM read_parquet(${lit(local[i]!)})`;
  });
  // Chunks of a re-sent read can overlap: one point per timestamp.
  const res = await rows(c, `SELECT * FROM (${selects.join(' UNION ALL ')}) QUALIFY row_number() OVER (PARTITION BY t ORDER BY t) = 1 ORDER BY t`);
  const t = res.map((r) => Number(r.t));
  const cols: Record<string, (number | null)[]> = {};
  for (const col of info.cols) cols[col] = res.map((r) => (r[col] == null ? null : Number(r[col])));
  return { name, unit: info.unit, t, cols, info };
}

export function rawDoc(doc: WorkoutDataDoc | null, provider: string | null = null): WorkoutDataDoc {
  if (provider) {
    throw new ToolError('no_data', `This workout was read directly from ${provider}, and KROK has no raw data (heart rate samples, route) from that service yet. Use get_workout for its summary, or the Apple Health copy listed by get_workouts if there is one.`);
  }
  if (!doc || Object.keys(doc.streams).length === 0) {
    throw new ToolError('no_data', 'No raw data has been synced for this workout yet. It may still be uploading (the summary arrives first). Ask the user to open KROK and pull down to sync, then try again.');
  }
  return doc;
}

export function rawStatus(doc: WorkoutDataDoc | null): 'complete' | 'partial' | 'none' {
  if (!doc || Object.keys(doc.streams).length === 0) return 'none';
  return doc.rawComplete ? 'complete' : 'partial';
}

/** Health metrics carry float noise (26388.047698444407 steps); keep them readable and cheap in tokens. */
function tidyMetric(v: unknown): unknown {
  if (typeof v !== 'number' || !Number.isFinite(v)) return v;
  const a = Math.abs(v);
  return round(v, a >= 1000 ? 0 : a >= 10 ? 1 : 2);
}
const tidyMetrics = (m: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, tidyMetric(v)]));

/** Apple stores weather humidity as a fraction x 10000 with a "%" unit ("8100 %" means 81%). */
function tidyMetadata(md: unknown): unknown {
  if (!md || typeof md !== 'object') return md ?? null;
  const out: Record<string, unknown> = { ...(md as Record<string, unknown>) };
  const h = out.HKWeatherHumidity;
  const m = typeof h === 'string' ? /^\s*([\d.]+)\s*%\s*$/.exec(h) : null;
  if (m && Number(m[1]) > 100) out.HKWeatherHumidity = `${round(Number(m[1]) / 100, 0)} %`;
  // HKSwimmingLocationType is an enum (1 pool, 2 open water); older uploads stored 0/1 as booleans.
  const loc = out.HKSwimmingLocationType;
  if (loc === true || loc === 1) out.HKSwimmingLocationType = 'pool';
  else if (loc === 2) out.HKSwimmingLocationType = 'open water';
  else if (loc === false || loc === 0) out.HKSwimmingLocationType = 'unknown';
  Object.assign(out, derivedWeather(out));
  return out;
}

/** Dew point and heat index from Apple's workout weather ("24 degC", "81 %"): how humid it felt, which drives heart rate drift in the heat. */
export function derivedWeather(md: Record<string, unknown>): Record<string, number> {
  const tm = typeof md.HKWeatherTemperature === 'string' ? /^\s*(-?[\d.]+)\s*(degC|degF)/.exec(md.HKWeatherTemperature) : null;
  const hm = typeof md.HKWeatherHumidity === 'string' ? /^\s*([\d.]+)\s*%/.exec(md.HKWeatherHumidity) : null;
  if (!tm || !hm) return {};
  const tc = tm[2] === 'degF' ? (Number(tm[1]) - 32) / 1.8 : Number(tm[1]);
  const rh = Number(hm[1]);
  if (!Number.isFinite(tc) || !Number.isFinite(rh) || rh <= 0 || rh > 100) return {};
  const alpha = Math.log(rh / 100) + (17.62 * tc) / (243.12 + tc);
  const out: Record<string, number> = { derived_dew_point_c: round((243.12 * alpha) / (17.62 - alpha), 1) };
  const tf = tc * 1.8 + 32;
  if (tf >= 80 && rh >= 40) {
    // Rothfusz regression (National Weather Service), valid for hot, humid conditions.
    const hi = -42.379 + 2.04901523 * tf + 10.14333127 * rh - 0.22475541 * tf * rh - 0.00683783 * tf * tf - 0.05481717 * rh * rh + 0.00122874 * tf * tf * rh + 0.00085282 * tf * rh * rh - 0.00000199 * tf * tf * rh * rh;
    out.derived_heat_index_c = round((hi - 32) / 1.8, 1);
  }
  return out;
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export function eventsOf(extra: Record<string, unknown>): WorkoutEvent[] {
  const ev = extra.ev;
  if (!Array.isArray(ev)) return [];
  return ev.filter((e): e is WorkoutEvent => !!e && typeof e === 'object' && typeof (e as WorkoutEvent).t === 'number' && typeof (e as WorkoutEvent).type === 'number');
}

/** Compact Apple-computed summary shared by list and detail views. */
export function summaryOf(w: WorkoutRow) {
  const x = w.extra;
  const dur = num(x.dur);
  const dist = num(x.dist);
  return {
    id: w.id,
    start: w.startLocal,
    end: w.endLocal,
    activity: typeof x.actName === 'string' ? x.actName : 'Unknown',
    duration_min: round(dur !== null ? dur / 60 : (w.e - w.s) / 60_000, 1),
    active_kcal: round(num(x.en), 1),
    distance_km: dist !== null ? round(dist / 1000, 3) : null,
    avg_hr: round(num(x.hrAvg), 1),
    max_hr: round(num(x.hrMax), 1),
    source: w.src,
    // Read directly from a service KROK connects to (sources/store.ts), not from Apple Health.
    ...(typeof x.provider === 'string' ? { source_kind: 'service' as const } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// get_workouts / get_workout

export async function getWorkouts(deps: QueryDeps, args: { start_date: string; end_date: string; timezone?: string; activity?: string; limit?: number }): Promise<ToolResult> {
  const r = range(deps, args);
  const cap = Math.min(args.limit ?? MAX_LIST, MAX_LIST);
  return withDuck(async (c, dir) => {
    const [startUtc, endUtc] = await localRangeToUtc(c, r.tz, r.start, r.end);
    const budget = { bytes: 0 };
    const man = await loadType(c, dir, deps, WORKOUT_TYPE, roughUtcRange(r.start, r.end), 'w', { what: 'raw', budget });
    // Workouts KROK reads directly from other services (sources/store.ts), in the same table, labelled by source.
    const services = await addSourceRows(c, dir, deps, 'workout', roughUtcRange(r.start, r.end), 'w', budget);
    const filters = [`s >= ${startUtc} AND s < ${endUtc}`, `k = 'w'`];
    if (args.activity) filters.push(`json_extract_string(extra, '$.actName') ILIKE ${lit('%' + args.activity.replace(/[\\%_]/g, '\\$&') + '%')} ESCAPE '\\'`);
    const out = await rows(c, `${SELECT_W(r.tz)} WHERE ${filters.join(' AND ')} ORDER BY s, id LIMIT ${cap + 1}`);
    const truncated = out.length > cap;
    if (truncated) out.length = cap;
    // One read per listed Apple Health workout (not one per workout the user has ever synced); services have no raw data yet.
    const docs = new Map((await Promise.all(out.filter((row) => !EXT_ID_RE.test(String(row.id))).map((row) => deps.meta.getWorkoutData(deps.uid, String(row.id))))).flatMap((d) => (d ? [[d.wid, d] as const] : [])));
    const all = out.map(toWorkoutRow);
    const byId = new Map(all.map((w) => [w.id, w]));
    const dropped = duplicateOf(all.map(recordingOf));
    const copies = new Map<string, { id: string; source: string | null; has?: string[] }[]>();
    for (const w of all) {
      const kept = dropped.get(w.id);
      if (!kept) continue;
      const has = extrasOf(w.extra, byId.get(kept)!.extra);
      copies.set(kept, [...(copies.get(kept) ?? []), { id: w.id, source: w.src, ...(has.length ? { has } : {}) }]);
    }
    const list = all.filter((w) => !dropped.has(w.id)).map((w) => ({
      ...summaryOf(w), raw_data: rawStatus(docs.get(w.id) ?? null),
      ...(copies.has(w.id) ? { also_recorded_as: copies.get(w.id) } : {}),
    }));
    const notes = ['duration_min excludes pauses. distance_km and avg_hr are null when the workout recorded none.', 'raw_data: complete = all raw streams synced; partial = still uploading; none = summary only.'];
    if (all.some((w) => isServiceRow(w.extra))) notes.push(SERVICE_NOTE);
    if (dropped.size) notes.push(DUPLICATE_NOTE);
    if (truncated) {
      // Restart on the last listed day (not after it), so that day's remaining workouts are not skipped.
      notes.push(`More workouts match than the ${cap} shown (oldest first). To see the rest, call again starting on ${all[all.length - 1]!.startLocal.slice(0, 10)} (that day's workouts may repeat), or narrow the range or activity filter.`);
    }
    const hint = await readinessHint(deps);
    if (hint) notes.push(hint);
    return {
      ...envelope(deps, [[WORKOUT_TYPE, man], ...services], isComplete(man, startUtc, endUtc, deps.now()) && sourcesComplete(services, startUtc, endUtc, deps.now()), notes),
      timezone: r.tz, count: list.length, truncated, workouts: list,
    };
  });
}

export async function getWorkout(deps: QueryDeps, args: { workout_id: string; timezone?: string }): Promise<ToolResult> {
  const tz = validTz(args.timezone ?? deps.tz);
  return withDuck(async (c, dir) => {
    const { man, row, doc, type, provider } = await findWorkout(c, dir, deps, args.workout_id, tz);
    const x = row.extra;
    const dup = await recordingsAround(c, dir, deps, row, tz);
    const events = eventsOf(x);
    const pauses = pausesFromEvents(events, row.e);
    // Auto-detected segments (one per ~km, often overlapping) add noise; their count stays in events.counts.
    const listed = events.filter((e) => EVENT_NAMES[e.type] !== 'segment');
    const day = row.startLocal.slice(0, 10);
    const { byDay, mans: dailyMans } = await dailyMaps(c, dir, deps, await enabledCategories(deps), row.s - 3 * DAY_MS, row.s + DAY_MS, dayBefore(day), day);
    const dailyMan = dailyMans.find(([t]) => t === DAILY_TYPE)?.[1] ?? null;
    const daily = Object.fromEntries([...byDay.entries()].map(([d, m]) => [d, tidyMetrics(m)]));
    const streams = doc
      ? Object.entries(doc.streams).map(([name, s]) => ({
          name, points: s.points, unit: s.unit, columns: s.cols,
          expected_points: doc.expected?.[name] ?? null,
        }))
      : [];
    const eventCounts: Record<string, number> = {};
    for (const e of events) eventCounts[EVENT_NAMES[e.type] ?? `type_${e.type}`] = (eventCounts[EVENT_NAMES[e.type] ?? `type_${e.type}`] ?? 0) + 1;
    const complete = isComplete(man, row.s, row.e, deps.now());
    const notes = [
      'apple_summary comes from Apple Health as recorded by the source app or watch. Raw data is available through get_workout_series and get_workout_route; calculations through the workout_* tools.',
      'daily_context: "same_day" is the workout date; "previous_day" is the day before (e.g. last night\'s sleep is dated the morning it ends).',
    ];
    if (dup.listedAs) notes.push(`This recording is a copy of the same session: get_workouts lists ${dup.listedAs.id} (${dup.listedAs.source ?? 'unknown source'}) instead. Never add the two together.`);
    if (dup.others.length) notes.push('other_recordings: the same session recorded by other sources, with only the extra data they hold (strength sets, laps, the service\'s own scores), each labelled with its source. Never add their numbers to this workout\'s.');
    const copies = { ...(dup.listedAs ? { listed_as: dup.listedAs } : {}), ...(dup.others.length ? { other_recordings: dup.others } : {}) };
    if (provider) {
      // Read directly from a service: its own summary, no Apple statistics, events or raw data.
      return {
        ...envelope(deps, [[type, man], [DAILY_TYPE, dailyMan]], complete, [
          `This workout was read by KROK directly from ${row.src ?? provider}, not from Apple Health. service_summary holds that service's own values under its own names; KROK has no raw data (heart rate samples, route) from it yet, so the workout_* calculation tools do not apply.`,
          notes[1]!, ...notes.slice(2),
        ]),
        timezone: tz,
        workout: { ...summaryOf(row), device: row.dev },
        service_summary: {
          sport: x.sport ?? null,
          laps: x.laps ?? null,
          strength_sets: x.sets ?? null,
          service_metrics: x.metrics ?? null,
        },
        ...copies,
        daily_context: { same_day: daily[day] ?? null, previous_day: daily[dayBefore(day)] ?? null },
      };
    }
    if (rawStatus(doc) !== 'complete') notes.push(`Raw data for this workout is ${rawStatus(doc) === 'none' ? 'not synced yet' : 'still uploading'}. Summary values are available; raw analysis may be incomplete.`);
    return {
      ...envelope(deps, [[WORKOUT_TYPE, man], [DAILY_TYPE, dailyMan]], complete, notes),
      timezone: tz,
      workout: {
        ...summaryOf(row),
        source_bundle_id: row.bid,
        device: row.dev,
        paused_seconds: round(pauses.reduce((n, p) => n + (p.e - p.s), 0) / 1000, 1),
        sub_activities: Array.isArray(x.acts) ? x.acts : null,
        // The plan it was run from (scheduled in Apple's Workout app by any app): kind and a short description of its steps.
        planned_workout: x.plan ?? null,
        // Apple's own zones for this workout (boundaries Apple used and time in each zone, per quantity such as HeartRate), iOS 27+.
        apple_zones: x.zones ?? null,
      },
      apple_summary: {
        statistics: x.stats ?? null,
        metadata: tidyMetadata(x.md),
        extra: Object.fromEntries(Object.entries(x).filter(([k]) => !['actName', 'dur', 'en', 'dist', 'hrAvg', 'hrMax', 'ev', 'acts', 'md', 'stats', 'act', 'plan', 'zones'].includes(k))),
      },
      events: {
        counts: eventCounts,
        list: listed.slice(0, 100).map((e) => ({ offset_seconds: round((e.t - row.s) / 1000, 1), type: EVENT_NAMES[e.type] ?? `type_${e.type}`, duration_seconds: round(e.dur ?? 0, 1), ...(e.md && typeof e.md === 'object' ? { details: e.md } : {}) })),
        truncated: listed.length > 100,
        segments_omitted_from_list: events.length - listed.length,
      },
      raw_data: { status: rawStatus(doc), streams },
      ...copies,
      daily_context: { same_day: daily[day] ?? null, previous_day: daily[dayBefore(day)] ?? null },
    };
  });
}

/**
 * The same session's other recordings around one workout (Apple Health and every service), by the shared duplicate
 * rule: the copy listed instead of this one, or the copies listed under it with the extra data they hold.
 */
async function recordingsAround(c: DuckDBConnection, dir: string, deps: QueryDeps, row: WorkoutRow, tz: string) {
  const span: [number, number] = [row.s - DAY_MS, row.e + DAY_MS];
  const budget = { bytes: 0 };
  await loadType(c, dir, deps, WORKOUT_TYPE, span, 'nb', { what: 'raw', budget });
  await addSourceRows(c, dir, deps, 'workout', span, 'nb', budget);
  const near = (await rows(c, `${SELECT_W(tz, 'nb')} WHERE k = 'w' AND s < ${span[1]} AND e > ${span[0]} ORDER BY s, id`)).map(toWorkoutRow);
  if (!near.some((w) => w.id === row.id)) near.push(row);
  const dropped = duplicateOf(near.map(recordingOf));
  const keptId = dropped.get(row.id);
  const kept = keptId ? near.find((w) => w.id === keptId) ?? null : null;
  const others = near.filter((w) => dropped.get(w.id) === row.id).map((w) => {
    const has = extrasOf(w.extra, row.extra);
    return {
      id: w.id, source: w.src,
      ...(has.includes('strength_sets') ? { strength_sets: w.extra.sets } : {}),
      ...(has.includes('laps') ? { laps: w.extra.laps ?? eventsOf(w.extra).filter((e) => e.type === 3).map((e) => ({ offset_seconds: round((e.t - w.s) / 1000, 1), duration_seconds: round(e.dur ?? 0, 1) })) } : {}),
      ...(has.includes('provider_metrics') ? { service_metrics: w.extra.metrics } : {}),
    };
  });
  return { listedAs: kept ? { id: kept.id, source: kept.src } : null, others };
}

function dayBefore(day: string): string {
  return new Date(Date.parse(day + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// get_workout_series / get_workout_route

export interface SeriesArgs {
  workout_id: string;
  stream: string;
  start_offset_seconds?: number;
  end_offset_seconds?: number;
  max_points?: number;
  mode?: 'downsample' | 'raw';
  cursor?: number;
  timezone?: string;
}

function pointLimit(n: number | undefined): number {
  const v = n ?? DEFAULT_POINTS;
  if (!Number.isInteger(v) || v < 2 || v > MAX_POINTS) throw new ToolError('bad_request', `max_points must be a whole number from 2 to ${MAX_POINTS}.`);
  return v;
}

export async function getWorkoutSeries(deps: QueryDeps, args: SeriesArgs): Promise<ToolResult> {
  const limit = pointLimit(args.max_points);
  if ((args.start_offset_seconds ?? -Infinity) > (args.end_offset_seconds ?? Infinity)) {
    throw new ToolError('bad_request', 'start_offset_seconds is after end_offset_seconds.');
  }
  return withDuck(async (c, dir) => {
    const found = await findWorkout(c, dir, deps, args.workout_id, validTz(args.timezone ?? deps.tz));
    const { man, row } = found;
    const doc = rawDoc(found.doc, found.provider);
    const name = resolveStreamName(doc, args.stream);
    if (name === 'route') throw new ToolError('bad_request', 'Use get_workout_route for GPS data.');
    const s = await loadStream(c, dir, deps, doc, name, { bytes: 0 });
    const from = row.s + (args.start_offset_seconds ?? -Infinity) * 1000;
    const to = row.s + (args.end_offset_seconds ?? Infinity) * 1000;
    const idx: number[] = [];
    s.t.forEach((t, i) => {
      if (t >= from && t <= to && s.cols.v?.[i] != null) idx.push(i);
    });
    const v = s.cols.v ?? [];
    const off = (i: number) => round((s.t[i]! - row.s) / 1000, 1);
    const base = {
      ...envelope(deps, [[WORKOUT_TYPE, man]], doc.rawComplete, doc.rawComplete ? [] : ['Raw data for this workout is still uploading; the series may be incomplete.']),
      workout_id: row.id, stream: name, unit: s.unit, points_in_range: idx.length, points_in_stream: s.t.length,
      columns: ['offset_seconds', 'value'],
    };
    if (args.mode === 'raw') {
      const start = args.cursor ?? 0;
      if (!Number.isInteger(start) || start < 0) throw new ToolError('bad_request', 'cursor must be 0 or the next_cursor of a previous call.');
      const page = idx.slice(start, start + limit);
      const next = start + limit < idx.length ? start + limit : null;
      return { ...base, mode: 'raw', returned: page.length, next_cursor: next, points: page.map((i) => [off(i), v[i]]) };
    }
    if (idx.length <= limit) return { ...base, mode: 'downsample', downsampled: false, returned: idx.length, points: idx.map((i) => [off(i), v[i]]) };
    // Equal-time buckets: mean, min and max of each.
    const t0 = s.t[idx[0]!]!;
    const t1 = s.t[idx[idx.length - 1]!]!;
    const width = (t1 - t0) / limit || 1;
    const buckets = new Map<number, { sum: number; n: number; min: number; max: number }>();
    for (const i of idx) {
      const b = Math.min(limit - 1, Math.floor((s.t[i]! - t0) / width));
      const val = v[i]!;
      const cur = buckets.get(b);
      if (cur) {
        cur.sum += val; cur.n++; cur.min = Math.min(cur.min, val); cur.max = Math.max(cur.max, val);
      } else buckets.set(b, { sum: val, n: 1, min: val, max: val });
    }
    return {
      ...base, mode: 'downsample', downsampled: true, bucket_seconds: round(width / 1000, 1),
      columns: ['offset_seconds_bucket_start', 'mean', 'min', 'max'],
      returned: buckets.size,
      points: [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([b, x]) => [round((t0 + b * width - row.s) / 1000, 1), round(x.sum / x.n, 2), x.min, x.max]),
      notes: [...(base.notes as string[]), 'Values are averaged per time bucket (mean/min/max shown). Use mode "raw" with next_cursor to page through every reading.'],
    };
  });
}

export interface RouteArgs {
  workout_id: string;
  max_points?: number;
  include_full_route?: boolean;
  mode?: 'downsample' | 'raw';
  cursor?: number;
  timezone?: string;
}

export async function loadRoute(c: DuckDBConnection, dir: string, deps: QueryDeps, doc: WorkoutDataDoc): Promise<RoutePoints> {
  if (!doc.streams.route) throw new ToolError('not_found', `This workout has no GPS route. Available streams: ${Object.keys(doc.streams).join(', ')}.`);
  const s = await loadStream(c, dir, deps, doc, 'route', { bytes: 0 });
  return { t: s.t, lat: s.cols.lat ?? [], lon: s.cols.lon ?? [], alt: s.cols.alt, spd: s.cols.spd };
}

export async function getWorkoutRoute(deps: QueryDeps, args: RouteArgs): Promise<ToolResult> {
  const limit = pointLimit(args.max_points);
  return withDuck(async (c, dir) => {
    const found = await findWorkout(c, dir, deps, args.workout_id, validTz(args.timezone ?? deps.tz));
    const { man, row } = found;
    const doc = rawDoc(found.doc, found.provider);
    const route = await loadRoute(c, dir, deps, doc);
    const all = routeDistance(route);
    const total = all.d[all.d.length - 1] ?? 0;
    const notes: string[] = [];
    if (!doc.rawComplete) notes.push('Raw data for this workout is still uploading; the route may be incomplete.');
    let keep = all.idx;
    if (!args.include_full_route) {
      const trimmed = trimRouteIndexes(route, ROUTE_TRIM_M);
      if (!trimmed) {
        throw new ToolError('bad_request', `This route is shorter than ${ROUTE_TRIM_M * 2} m, so it cannot be shown without revealing where it starts and ends. Pass include_full_route=true only if the user explicitly asks for exact locations.`);
      }
      keep = trimmed.keep;
      notes.push(`Privacy: the first and last ${ROUTE_TRIM_M} m of the route are hidden so home and work locations are not exposed. Pass include_full_route=true only if the user explicitly asks for exact start and end points.`);
    }
    const lat = route.lat;
    const lon = route.lon;
    const point = (i: number) => [round((route.t[i]! - row.s) / 1000, 1), round(lat[i]!, 6), round(lon[i]!, 6), route.alt?.[i] != null ? round(route.alt[i]!, 1) : null, route.spd?.[i] != null ? round(route.spd[i]!, 2) : null];
    const lats = keep.map((i) => lat[i]!);
    const lons = keep.map((i) => lon[i]!);
    const base = {
      ...envelope(deps, [[WORKOUT_TYPE, man]], doc.rawComplete, notes),
      workout_id: row.id,
      columns: ['offset_seconds', 'lat', 'lon', 'altitude_m', 'speed_mps'],
      route_points_total: route.t.length, route_points_shown_range: keep.length,
      total_distance_m: round(total, 1),
      bounding_box: keep.length ? { min_lat: Math.min(...lats), max_lat: Math.max(...lats), min_lon: Math.min(...lons), max_lon: Math.max(...lons) } : null,
      trimmed_ends: !args.include_full_route,
    };
    if (args.mode === 'raw') {
      const start = args.cursor ?? 0;
      if (!Number.isInteger(start) || start < 0) throw new ToolError('bad_request', 'cursor must be 0 or the next_cursor of a previous call.');
      const page = keep.slice(start, start + limit);
      return { ...base, mode: 'raw', returned: page.length, next_cursor: start + limit < keep.length ? start + limit : null, points: page.map(point) };
    }
    const shown = thin(keep, limit);
    return { ...base, mode: 'downsample', downsampled: shown.length < keep.length, returned: shown.length, points: shown.map(point) };
  });
}

// ---------------------------------------------------------------------------------------------
// Calculation tools

export interface CalcContext {
  c: DuckDBConnection;
  dir: string;
  row: WorkoutRow;
  doc: WorkoutDataDoc;
  man: Awaited<ReturnType<typeof findWorkout>>['man'];
  pauses: Pause[];
  budget: { bytes: number };
}

export async function calcContext(c: DuckDBConnection, dir: string, deps: QueryDeps, workoutId: string, timezone?: string): Promise<CalcContext> {
  const found = await findWorkout(c, dir, deps, workoutId, validTz(timezone ?? deps.tz));
  const { man, row } = found;
  const doc = rawDoc(found.doc, found.provider);
  return { c, dir, row, doc, man, pauses: pausesFromEvents(eventsOf(row.extra), row.e), budget: { bytes: 0 } };
}

/** A calculation context for a workout whose summary row is already loaded (no per-workout partition scan). */
export function calcContextFromRow(c: DuckDBConnection, dir: string, row: WorkoutRow, doc: WorkoutDataDoc, man: CalcContext['man'], budget: { bytes: number }): CalcContext {
  return { c, dir, row, doc, man, pauses: pausesFromEvents(eventsOf(row.extra), row.e), budget };
}

/**
 * Summary rows of every workout starting in a local date range (inclusive), oldest first, without the
 * get_workouts row cap. Reads only the monthly partitions that overlap the range. `activity` is a
 * case-insensitive substring of Apple's activity name (e.g. "running").
 */
export async function loadWorkoutSummaries(c: DuckDBConnection, dir: string, deps: QueryDeps, tz: string, startDate: string, endDate: string, opts: { activity?: string; budget?: { bytes: number } } = {}) {
  const [startUtc, endUtc] = await localRangeToUtc(c, tz, startDate, endDate);
  const man = await loadType(c, dir, deps, WORKOUT_TYPE, roughUtcRange(startDate, endDate), 'w', { what: 'raw', budget: opts.budget ?? { bytes: 0 } });
  const filters = [`s >= ${startUtc} AND s < ${endUtc}`, `k = 'w'`];
  if (opts.activity) filters.push(`json_extract_string(extra, '$.actName') ILIKE ${lit('%' + opts.activity.replace(/[\\%_]/g, '\\$&') + '%')} ESCAPE '\\'`);
  const out = await rows(c, `${SELECT_W(tz)} WHERE ${filters.join(' AND ')} ORDER BY s`);
  return { man, startUtc, endUtc, workouts: out.map(toWorkoutRow) };
}

export const calcEnvelope = (deps: QueryDeps, ctx: CalcContext, notes: string[] = []) =>
  envelope(deps, [[WORKOUT_TYPE, ctx.man]], ctx.doc.rawComplete, ctx.doc.rawComplete ? notes : [...notes, 'Raw data for this workout is still uploading; results may change.']);

export async function hrOf(deps: QueryDeps, ctx: CalcContext): Promise<LoadedStream> {
  if (!ctx.doc.streams.HeartRate) throw new ToolError('no_data', `This workout has no heart rate data. Available streams: ${Object.keys(ctx.doc.streams).join(', ')}.`);
  return loadStream(ctx.c, ctx.dir, deps, ctx.doc, 'HeartRate', ctx.budget);
}

export type DistanceSource = 'auto' | 'route' | 'distance';

export async function distanceOf(deps: QueryDeps, ctx: CalcContext, source: DistanceSource = 'auto'): Promise<{ dist: DistSeries; used: string }> {
  const stream = DISTANCE_STREAMS.find((n) => ctx.doc.streams[n]);
  if (source !== 'route' && stream) {
    const s = await loadStream(ctx.c, ctx.dir, deps, ctx.doc, stream, ctx.budget);
    return { dist: distanceFromIncrements(s.t, s.cols.v ?? [], ctx.row.s), used: stream };
  }
  if (source === 'distance') throw new ToolError('no_data', 'This workout has no distance stream. Try distance_source "route" or "auto".');
  if (!ctx.doc.streams.route) throw new ToolError('no_data', 'This workout has neither a distance stream nor a GPS route, so distance-based calculations are not possible.');
  const route = await loadRoute(ctx.c, ctx.dir, deps, ctx.doc);
  const rd = routeDistance(route);
  return { dist: { t: rd.t, d: rd.d }, used: 'route (GPS)' };
}

export async function workoutHrZones(deps: QueryDeps, args: { workout_id: string; max_hr?: number; zones_bpm?: number[]; timezone?: string }): Promise<ToolResult> {
  let zb;
  try {
    zb = zoneBounds(args);
  } catch (err) {
    throw new ToolError('bad_request', `${(err as Error).message}. Ask the user for their maximum heart rate or their zone boundaries; do not guess.`);
  }
  return withDuck(async (c, dir) => {
    const ctx = await calcContext(c, dir, deps, args.workout_id, args.timezone);
    const hr = await hrOf(deps, ctx);
    const moving = movingMs(ctx.pauses, ctx.row.s, ctx.row.e) / 1000;
    const result = heartRateZones(weightReadings(hr.t, hr.cols.v ?? [], ctx.row.e, ctx.pauses), zb.bounds, moving);
    return {
      ...calcEnvelope(deps, ctx, ['Time is counted between consecutive heart rate readings (gaps over 30 s count as unmeasured); paused time is excluded.']),
      workout_id: ctx.row.id, method: zb.method, ...result,
    };
  });
}

export async function workoutSplits(deps: QueryDeps, args: { workout_id: string; unit?: 'km' | 'mi'; distance_source?: DistanceSource; timezone?: string }): Promise<ToolResult> {
  return withDuck(async (c, dir) => {
    const ctx = await calcContext(c, dir, deps, args.workout_id, args.timezone);
    const { dist, used } = await distanceOf(deps, ctx, args.distance_source);
    const unit = args.unit ?? 'km';
    const hr = ctx.doc.streams.HeartRate ? await loadStream(c, dir, deps, ctx.doc, 'HeartRate', ctx.budget) : null;
    const routeAlt = ctx.doc.streams.route ? await loadRoute(c, dir, deps, ctx.doc) : null;
    const rows_ = splits({
      dist, unitM: unit === 'km' ? 1000 : 1609.344, startMs: ctx.row.s, pauses: ctx.pauses,
      hr: hr ? { t: hr.t, v: hr.cols.v ?? [] } : undefined,
      alt: routeAlt?.alt ? { t: routeAlt.t, v: routeAlt.alt } : undefined,
    });
    return {
      ...calcEnvelope(deps, ctx, [`Distance source: ${used}. Pace is moving time (pauses removed) per ${unit}. Elevation gain and avg_hr are null when those streams are missing.`]),
      workout_id: ctx.row.id, unit, distance_source: used,
      splits: rows_.map((r) => ({ ...r, pace: formatPace(r.pace_seconds_per_unit) })),
    };
  });
}

export async function workoutHrDrift(deps: QueryDeps, args: { workout_id: string; distance_source?: DistanceSource; timezone?: string }): Promise<ToolResult> {
  return withDuck(async (c, dir) => {
    const ctx = await calcContext(c, dir, deps, args.workout_id, args.timezone);
    const hr = await hrOf(deps, ctx);
    let dist: DistSeries | undefined;
    let used: string | null = null;
    try {
      const d = await distanceOf(deps, ctx, args.distance_source);
      dist = d.dist;
      used = d.used;
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
    }
    const result = heartRateDrift({ readings: weightReadings(hr.t, hr.cols.v ?? [], ctx.row.e, ctx.pauses), startMs: ctx.row.s, endMs: ctx.row.e, pauses: ctx.pauses, dist });
    return {
      ...calcEnvelope(deps, ctx, ['Compares the first and second half of moving time. decoupling_percent > 0 means speed per heartbeat fell in the second half; it is null without a distance source.']),
      workout_id: ctx.row.id, distance_source: used, ...result,
    };
  });
}

export async function workoutBestEfforts(deps: QueryDeps, args: { workout_id: string; distances_m?: number[]; distance_source?: DistanceSource; timezone?: string }): Promise<ToolResult> {
  const targets = args.distances_m ?? [400, 1000, 1609.344, 3000, 5000, 10000, 21097.5];
  if (targets.length > 12 || targets.some((d) => !Number.isFinite(d) || d <= 0)) throw new ToolError('bad_request', 'distances_m must be up to 12 positive numbers of metres.');
  return withDuck(async (c, dir) => {
    const ctx = await calcContext(c, dir, deps, args.workout_id, args.timezone);
    const { dist, used } = await distanceOf(deps, ctx, args.distance_source);
    const efforts = bestEfforts(dist, targets, ctx.row.s, ctx.pauses);
    return {
      ...calcEnvelope(deps, ctx, [`Fastest continuous stretch of each distance within this workout (moving time). Distance source: ${used}. Distances longer than the workout are omitted.`]),
      workout_id: ctx.row.id, distance_source: used,
      efforts: efforts.map((e) => ({ ...e, time: formatDuration(e.moving_seconds), pace_per_km: formatPace(e.pace_seconds_per_km), pace_per_mile: formatPace(e.pace_seconds_per_km * 1.609344) })),
    };
  });
}

export async function workoutElevation(deps: QueryDeps, args: { workout_id: string; timezone?: string }): Promise<ToolResult> {
  return withDuck(async (c, dir) => {
    const ctx = await calcContext(c, dir, deps, args.workout_id, args.timezone);
    const route = await loadRoute(c, dir, deps, ctx.doc);
    const result = elevationProfile(route);
    if (!result) throw new ToolError('no_data', 'This route has no altitude data.');
    return {
      ...calcEnvelope(deps, ctx, ['Computed from GPS altitude, lightly smoothed, ignoring changes under 2 m. Apple\'s own elevation figure (in get_workout metadata) may differ.']),
      workout_id: ctx.row.id, ...result,
    };
  });
}

export const formatPace = (secPerUnit: number | null): string | null => (secPerUnit == null || !Number.isFinite(secPerUnit) ? null : formatDuration(secPerUnit).replace(/^0:/, ''));

export function formatDuration(totalSeconds: number): string {
  const s = Math.round(totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------------------------
// Daily context

export { getDailyContext } from './health.js';
