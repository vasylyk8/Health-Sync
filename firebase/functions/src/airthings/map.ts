/**
 * Airthings hourly averages -> one KROK daily row per local calendar day (docs/DATA_CONTRACT.md, Airthings section).
 *
 * Each device (room) keeps its own metrics: the key ends with `@<room>` (the device's name in the Airthings app), so two
 * rooms are never averaged together. Per day and room, from the hourly averages Airthings computes:
 *   - `...Avg`        mean of the day's hourly averages
 *   - `...PeakHour`   highest hourly average (not the highest raw reading)
 *   - `...LowHour`    lowest hourly average (temperature only)
 *   - `...NightAvg`   mean of the hours starting 23:00-06:00 local, dated by the morning (like sleep)
 *   - `airHours@<room>` hours with at least one value (fewer than 24 = part of the day is missing)
 * Units are metric (KROK asks for `unit=metric`); a temperature or radon column not reported in °C or Bq/m³ is skipped,
 * never converted.
 */
import type { SourceDay } from '../sources/store.js';

type Stat = 'Avg' | 'PeakHour' | 'LowHour' | 'NightAvg';

/** Airthings sample column -> KROK metric stem, the unit Airthings must report for it, and the stats kept. */
export const SENSORS: Record<string, { stem: string; unit?: string[]; stats: Stat[] }> = {
  // Only temperature, radon and pressure change with the unit system (KROK asks for metric); their unit is checked.
  radonShortTermAvg: { stem: 'airRadonBqM3', unit: ['bq'], stats: ['Avg'] },
  temp: { stem: 'airTempC', unit: ['c'], stats: ['Avg', 'LowHour', 'PeakHour', 'NightAvg'] },
  // The same unit in both systems (Airthings' docs): ppm, ppb, µg/m³, %.
  co2: { stem: 'airCo2Ppm', stats: ['Avg', 'PeakHour', 'NightAvg'] },
  voc: { stem: 'airVocPpb', stats: ['Avg', 'PeakHour'] },
  pm25: { stem: 'airPm25UgM3', stats: ['Avg', 'PeakHour'] },
  pm1: { stem: 'airPm1UgM3', stats: ['Avg'] },
  humidity: { stem: 'airHumidityPct', stats: ['Avg', 'NightAvg'] },
};

export interface DeviceSeries {
  /** Room label as shown to the AI (unique per connection). */
  label: string;
  time: string[];
  columns: Record<string, (number | null)[]>;
  units: Record<string, string>;
}

/**
 * Room labels: the device name, else its product name, else "Airthings <last 4 of serial>"; `@` is removed (it
 * separates the metric from the room) and a duplicate name gets the serial's last 4 characters.
 */
export function roomLabels(devices: { serialNumber: string; name: string; productName: string | null }[]): Map<string, string> {
  const clean = (s: string) => s.replace(/[@\p{Cc}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const base = devices.map((d) => clean(d.name) || clean(d.productName ?? '') || `Airthings ${d.serialNumber.slice(-4)}`);
  const count = new Map<string, number>();
  for (const b of base) count.set(b.toLowerCase(), (count.get(b.toLowerCase()) ?? 0) + 1);
  const out = new Map<string, string>();
  devices.forEach((d, i) => {
    const name = base[i] ?? '';
    out.set(d.serialNumber, (count.get(name.toLowerCase()) ?? 0) > 1 ? `${name} ${d.serialNumber.slice(-4)}` : name);
  });
  return out;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function localParts(ms: number, tz: string): { day: string; hour: number } {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** A valid IANA timezone, else UTC. */
export function safeTz(tz: unknown): string {
  if (typeof tz !== 'string' || !tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

const nextDay = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const r1 = (x: number) => Math.round(x * 10) / 10;

interface Acc { all: number[]; night: number[] }

/**
 * Builds the daily rows for local dates in [fromDay, toDay] (inclusive). Dates outside are left out so a window that
 * starts mid-day never writes a partial first day. Returns the skipped columns (unexpected unit) for logging.
 */
export function buildDays(series: DeviceSeries[], tz: string, fromDay: string, toDay: string): { days: SourceDay[]; skipped: string[] } {
  const byDay = new Map<string, Record<string, number>>();
  const skipped: string[] = [];
  for (const dev of series) {
    const local = dev.time.map((t) => {
      const ms = Date.parse(t);
      return Number.isFinite(ms) ? localParts(ms, tz) : null;
    });
    const hours = new Map<string, Set<number>>();
    for (const [col, spec] of Object.entries(SENSORS)) {
      const values = dev.columns[col];
      if (!values) continue;
      const unit = dev.units[col];
      if (spec.unit && (unit === undefined || !spec.unit.includes(unit))) { skipped.push(col); continue; }
      const acc = new Map<string, Acc>();
      const get = (d: string) => { let a = acc.get(d); if (!a) { a = { all: [], night: [] }; acc.set(d, a); } return a; };
      values.forEach((v, i) => {
        const lp = local[i];
        if (v === null || !lp) return;
        get(lp.day).all.push(v);
        let h = hours.get(lp.day);
        if (!h) { h = new Set(); hours.set(lp.day, h); }
        h.add(i);
        if (lp.hour >= 23) get(nextDay(lp.day)).night.push(v);
        else if (lp.hour < 7) get(lp.day).night.push(v);
      });
      for (const [day, a] of acc) {
        if (day < fromDay || day > toDay) continue;
        const m = byDay.get(day) ?? {};
        const put = (stat: Stat, xs: number[], f: (xs: number[]) => number) => {
          if (spec.stats.includes(stat) && xs.length) m[`${spec.stem}${stat}@${dev.label}`] = r1(f(xs));
        };
        put('Avg', a.all, (xs) => xs.reduce((s, x) => s + x, 0) / xs.length);
        put('PeakHour', a.all, (xs) => Math.max(...xs));
        put('LowHour', a.all, (xs) => Math.min(...xs));
        // The night needs both halves in range: a night whose 23:00 hour is before the window is incomplete.
        if (day > fromDay) put('NightAvg', a.night, (xs) => xs.reduce((s, x) => s + x, 0) / xs.length);
        if (Object.keys(m).length) byDay.set(day, m);
      }
    }
    for (const [day, h] of hours) {
      const m = byDay.get(day);
      if (m && day >= fromDay && day <= toDay) m[`airHours@${dev.label}`] = h.size;
    }
  }
  const days = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, m]) => ({ day, m }));
  return { days, skipped: [...new Set(skipped)] };
}
