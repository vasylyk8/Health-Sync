/**
 * Maps Google Health API data points to KROK's §2a SourceWorkout / SourceDay (docs/DATA_CONTRACT.md, "Google Health").
 *
 * Rules:
 * - KROK's metric name only where meaning and unit are identical; otherwise `googlehealth_*` with the unit in the name.
 * - Google's HRV is RMSSD: always `hrvRmssd`, never `hrv` (Apple Health's `hrv` is SDNN).
 * - Exercise calories: Google does not say whether they are active or total, so they are kept as
 *   `metrics.calories_kcal` and never put into `en` (Apple's active energy).
 * - A night's sleep belongs to the local date it ends: the main sleep (`metadata.mainSleep`), else the longest session
 *   of at least 3 hours. Naps are never added to it or used in its place.
 * - Body weight: the latest reading of each local day.
 */
import { createHash } from 'node:crypto';
import { mapSportToApple } from '../polar/map.js';
import type { SourceDay, SourceWorkout } from '../sources/store.js';
import { civilDay, type GhDataPoint, type GhStepsDay } from './client.js';

type Metrics = Record<string, number>;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const round = (v: number, places = 2) => Math.round(v * 10 ** places) / 10 ** places;

/** Google Duration ("1234s", "12.5s") or a plain number of seconds. */
export function durationSec(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v !== 'string') return null;
  const m = /^(-?\d+(?:\.\d+)?)s$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

const timeMs = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** Local date of an instant, given Google's UTC offset ("3600s"); UTC when the offset is missing. */
export function localDay(ms: number, offset: unknown): string {
  const off = durationSec(typeof offset === 'string' ? offset.replace(/^-/, '') : offset) ?? 0;
  const sign = typeof offset === 'string' && offset.trim().startsWith('-') ? -1 : 1;
  return new Date(ms + sign * off * 1000).toISOString().slice(0, 10);
}

/** A data point's own id (last segment of `name`), made safe for KROK row ids. */
export function pointId(p: GhDataPoint): string | null {
  const name = typeof p.name === 'string' ? p.name : '';
  const last = name.split('/').pop() ?? '';
  if (!last) return null;
  if (/^[0-9A-Za-z._-]{1,64}$/.test(last)) return last;
  return createHash('sha256').update(last).digest('hex').slice(0, 40);
}

const interval = (o: Record<string, unknown>) => {
  const i = obj(o.interval) ?? {};
  return { s: timeMs(i.startTime), e: timeMs(i.endTime), startOffset: i.startUtcOffset, endOffset: i.endUtcOffset, civilEnd: civilDay(i.civilEndTime) };
};

function deviceName(p: GhDataPoint): string | null {
  const dev = obj(obj(p.dataSource)?.device);
  const name = [dev?.manufacturer, dev?.displayName ?? dev?.model].filter((x) => typeof x === 'string' && x).join(' ').trim();
  return name ? name.slice(0, 80) : null;
}

/** One `exercise` data point -> SourceWorkout (null when it has no id or no valid times). */
export function mapExercise(p: GhDataPoint): SourceWorkout | null {
  const ex = obj(p.exercise);
  const providerId = pointId(p);
  if (!ex || !providerId) return null;
  const { s, e } = interval(ex);
  if (s === null || e === null || e < s) return null;
  const type = typeof ex.exerciseType === 'string' ? ex.exerciseType : '';
  const sum = obj(ex.metricsSummary) ?? {};
  const dist = num(sum.distanceMillimeters);
  const hrAvg = num(sum.averageHeartRateBeatsPerMinute);
  const metrics: Metrics = {};
  const kcal = num(sum.caloriesKcal);
  if (kcal !== null && kcal >= 0) metrics.calories_kcal = round(kcal, 1);
  const steps = num(sum.steps);
  if (steps !== null && steps >= 0) metrics.steps = Math.round(steps);
  const gain = num(sum.elevationGainMillimeters);
  if (gain !== null && gain >= 0) metrics.elevation_gain_m = round(gain / 1000, 1);
  const azm = num(sum.activeZoneMinutes);
  if (azm !== null && azm >= 0) metrics.active_zone_min = Math.round(azm);
  const active = durationSec(ex.activeDuration);
  return {
    providerId,
    s,
    e,
    actName: mapSportToApple(type),
    sport: (typeof ex.displayName === 'string' && ex.displayName.trim() ? ex.displayName.trim() : type || 'Exercise').slice(0, 80),
    dur: active !== null && active > 0 ? Math.round(active) : Math.round((e - s) / 1000),
    dist: dist !== null && dist > 0 ? round(dist / 1000, 1) : null,
    en: null,
    hrAvg: hrAvg !== null && hrAvg > 0 ? round(hrAvg, 1) : null,
    hrMax: null,
    device: deviceName(p),
    metrics,
  };
}

/** Shortest session that can stand for a night when Google doesn't mark a main sleep. */
const MIN_NIGHT_MIN = 180;

interface Night { day: string; main: boolean; minutes: number; m: Metrics }

function mapSleep(p: GhDataPoint): Night | null {
  const sl = obj(p.sleep);
  if (!sl) return null;
  const { s, e, endOffset, civilEnd } = interval(sl);
  if (s === null || e === null || e <= s) return null;
  const day = civilEnd ?? localDay(e, endOffset);
  const sum = obj(sl.summary) ?? {};
  const m: Metrics = {};
  const asleep = num(sum.minutesAsleep);
  if (asleep !== null && asleep >= 0) m.sleepAsleepMin = Math.round(asleep);
  const awake = num(sum.minutesAwake);
  if (awake !== null && awake >= 0) m.sleepAwakeMin = Math.round(awake);
  const inBed = Math.round((e - s) / 60_000);
  m.sleepInBedMin = inBed;
  const stages = Array.isArray(sum.stagesSummary) ? (sum.stagesSummary as unknown[]) : [];
  for (const st of stages) {
    const o = obj(st);
    const mins = num(o?.minutes);
    if (!o || mins === null || mins < 0) continue;
    const key = o.type === 'LIGHT' ? 'sleepCoreMin' : o.type === 'DEEP' ? 'sleepDeepMin' : o.type === 'REM' ? 'sleepRemMin' : null;
    if (key) m[key] = Math.round(mins);
  }
  const main = obj(sl.metadata)?.mainSleep === true;
  return { day, main, minutes: inBed, m };
}

/** Values of a `daily-*` data point and the local date it belongs to. */
function dailyValue(p: GhDataPoint, field: string, value: string): { day: string; v: number } | null {
  const o = obj(p[field]);
  if (!o) return null;
  const day = civilDay(o.date);
  const v = num(o[value]);
  return day && v !== null ? { day, v } : null;
}

export interface GhDailyInput {
  sleep: GhDataPoint[];
  restingHr: GhDataPoint[];
  hrv: GhDataPoint[];
  spo2: GhDataPoint[];
  weight: GhDataPoint[];
  steps: GhStepsDay[];
}

/** Builds one complete row per local date from every daily source the sync read. */
export function buildDays(input: GhDailyInput): SourceDay[] {
  const days = new Map<string, Metrics>();
  const day = (d: string) => {
    let m = days.get(d);
    if (!m) days.set(d, (m = {}));
    return m;
  };

  for (const s of input.steps) if (s.steps > 0) day(s.day).steps = Math.round(s.steps);

  for (const p of input.restingHr) {
    const r = dailyValue(p, 'dailyRestingHeartRate', 'beatsPerMinute');
    if (r && r.v > 0) day(r.day).restingHr = round(r.v, 1);
  }
  for (const p of input.hrv) {
    const r = dailyValue(p, 'dailyHeartRateVariability', 'averageHeartRateVariabilityMilliseconds');
    if (r && r.v > 0) day(r.day).hrvRmssd = round(r.v, 1);
  }
  for (const p of input.spo2) {
    const o = obj(p.dailyOxygenSaturation);
    const d = civilDay(o?.date);
    if (!o || !d) continue;
    const avg = num(o.averagePercentage);
    const lo = num(o.lowerBoundPercentage);
    const hi = num(o.upperBoundPercentage);
    if (avg !== null && avg > 0) day(d).spo2Avg = round(avg, 1);
    if (lo !== null && lo > 0) day(d).googlehealth_spo2_low_pct = round(lo, 1);
    if (hi !== null && hi > 0) day(d).googlehealth_spo2_high_pct = round(hi, 1);
  }

  const latestWeight = new Map<string, { t: number; kg: number }>();
  for (const p of input.weight) {
    const w = obj(p.weight);
    const st = obj(w?.sampleTime);
    const t = timeMs(st?.physicalTime);
    const g = num(w?.weightGrams);
    if (!w || t === null || g === null || g <= 0) continue;
    const d = civilDay(st?.civilTime) ?? localDay(t, st?.utcOffset);
    const prev = latestWeight.get(d);
    if (!prev || t > prev.t) latestWeight.set(d, { t, kg: round(g / 1000, 2) });
  }
  for (const [d, w] of latestWeight) day(d).bodyMassKg = w.kg;

  const nights = new Map<string, Night>();
  for (const p of input.sleep) {
    const n = mapSleep(p);
    // A night is the main sleep; without that flag only a session of 3 hours or more counts (never a nap).
    if (!n || (!n.main && n.minutes < MIN_NIGHT_MIN)) continue;
    const prev = nights.get(n.day);
    const better = !prev || (n.main && !prev.main) || (n.main === prev.main && n.minutes > prev.minutes);
    if (better) nights.set(n.day, n);
  }
  for (const [d, n] of nights) Object.assign(day(d), n.m);

  return [...days.entries()]
    .filter(([, m]) => Object.keys(m).length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, m]) => ({ day: d, m }));
}
