/**
 * FIT activity files for Strava (docs/STRAVA.md).
 *
 * `encodeFit` is the reference for the phone's encoder (ios/HealthSync/Strava/FITEncoder.swift): both follow the same
 * steps with the same integer and rounding rules, and the phone's unit tests compare its bytes with the expected bytes
 * in shared/strava-fit-fixtures.json, which this encoder produces and Garmin's official decoder reads back
 * (test/unit/strava-fit.test.ts). Change both together, then run `npm run fit-fixtures`.
 *
 * `checkFit` runs on the server before a file is handed to Strava: Garmin's decoder must read it without errors, and its
 * session must match the workout KROK already has (start, length, sport, totals). A wrong file never reaches Strava.
 *
 * Rounding: every value is rounded with floor(x + 0.5) (never "round half to even" or away from zero) so that
 * JavaScript and Swift agree bit for bit. A value outside its field's range is left empty, never clamped.
 */
import { Decoder, Stream } from '@garmin/fitsdk';
import sportsJson from '../generated/strava-sports.json' with { type: 'json' };

export interface FitInput {
  sport: number;
  subSport: number;
  /** Unix milliseconds (integers). */
  startMs: number;
  endMs: number;
  /** Seconds east of UTC at the workout (for local_timestamp). */
  tzOffsetS: number;
  /** Paused intervals (Apple pause/resume events), Unix ms. */
  pauses: { startMs: number; endMs: number }[];
  /** GPS points; alt null when Apple marked the altitude as not measured. */
  route: { t: number; lat: number; lon: number; alt: number | null }[];
  hr: { t: number; v: number }[];
  power: { t: number; v: number }[];
  /** Already in FIT units (rpm; strides per minute for running). */
  cadence: { t: number; v: number }[];
  /** Apple's distance samples (metres over an interval). */
  distance: { s: number; e: number; m: number }[];
  /** Apple's own workout totals; null when Apple has none. */
  totals: { distanceM: number | null; kcal: number | null; ascentM: number | null; avgHr: number | null; maxHr: number | null };
}

export const FIT_EPOCH_S = 631_065_600;
const SEMICIRCLES = 2_147_483_648 / 180;
/** How long a reading stays valid for the following seconds without a new one. */
const HOLD_S = { hr: 30, power: 10, cadence: 10 } as const;
const MANUFACTURER_DEVELOPMENT = 255;
const PRODUCT_NAME = 'KROK';
const PRODUCT_NAME_SIZE = 16;

const U8 = 0x02, U16 = 0x84, U32 = 0x86, S32 = 0x85, ENUM = 0x00, STRING = 0x07;
const INVALID: Record<number, number> = { [U8]: 0xff, [U16]: 0xffff, [U32]: 0xffffffff, [S32]: 0x7fffffff, [ENUM]: 0xff };
const SIZE: Record<number, number> = { [U8]: 1, [U16]: 2, [U32]: 4, [S32]: 4, [ENUM]: 1 };

const round = (x: number) => Math.floor(x + 0.5);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** A rounded value, or null (written as the field's invalid value) when it does not fit the field: never squeezed in. */
const fit = (x: number | null, lo: number, hi: number) => { if (x === null || !Number.isFinite(x)) return null; const r = round(x); return r >= lo && r <= hi ? r : null; };
const fitTime = (unixS: number) => unixS - FIT_EPOCH_S;

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
export function fitCrc(bytes: ArrayLike<number>, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const b = bytes[i]!;
    let tmp = CRC_TABLE[crc & 0xf]!;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[b & 0xf]!;
    tmp = CRC_TABLE[crc & 0xf]!;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf]!;
  }
  return crc;
}

type Field = [num: number, baseType: number];

class Writer {
  readonly bytes: number[] = [];
  private readonly defined = new Map<number, Field[]>();
  u8(v: number) { this.bytes.push(v & 0xff); }
  u16(v: number) { this.u8(v); this.u8(v >>> 8); }
  u32(v: number) { this.u16(v & 0xffff); this.u16(v >>> 16); }
  define(local: number, global: number, fields: Field[]) {
    this.defined.set(local, fields);
    this.u8(0x40 | local); this.u8(0); this.u8(0); this.u16(global); this.u8(fields.length);
    for (const [num, base] of fields) { this.u8(num); this.u8(base === STRING ? PRODUCT_NAME_SIZE : SIZE[base]!); this.u8(base); }
  }
  /** One data message; `values` in field order; null writes the field's invalid value. */
  data(local: number, values: (number | string | null)[]) {
    const fields = this.defined.get(local)!;
    this.u8(local);
    fields.forEach(([, base], i) => {
      const v = values[i];
      if (base === STRING) {
        const s = typeof v === 'string' ? v : '';
        for (let k = 0; k < PRODUCT_NAME_SIZE; k++) this.u8(k < s.length && k < PRODUCT_NAME_SIZE - 1 ? s.charCodeAt(k) : 0);
        return;
      }
      const n = typeof v === 'number' ? v : INVALID[base]!;
      if (SIZE[base] === 1) this.u8(n);
      else if (SIZE[base] === 2) this.u16(n);
      else this.u32(n >>> 0);
    });
  }
}

/** The latest reading at or before second `t`, if not older than `hold` seconds. Samples sorted by time. */
function holdValue(samples: { sec: number; v: number }[], t: number, hold: number, from: { i: number }): number | null {
  while (from.i + 1 < samples.length && samples[from.i + 1]!.sec <= t) from.i++;
  const s = samples[from.i];
  if (!s || s.sec > t || t - s.sec > hold) return null;
  return s.v;
}

/** Cumulative distance in metres at Unix ms `T` from interval samples sorted by start. */
function distanceAt(samples: { s: number; e: number; m: number }[], T: number): number {
  let sum = 0;
  for (const d of samples) {
    if (d.e <= T) sum += d.m;
    else if (d.s < T) sum += (d.m * (T - d.s)) / (d.e - d.s);
  }
  return sum;
}

export function encodeFit(input: FitInput): Uint8Array {
  const S = Math.floor(input.startMs / 1000), E = Math.floor(input.endMs / 1000);
  // Every sort breaks ties on all fields, so the phone's encoder (whose sort is not stable) orders exactly the same way.
  const finite = Number.isFinite;
  const route = input.route
    .filter((p) => finite(p.lat) && finite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)
    .map((p) => ({ t: p.t, lat: p.lat, lon: p.lon, alt: p.alt !== null && finite(p.alt) ? p.alt : null }))
    .sort((a, b) => a.t - b.t || a.lat - b.lat || a.lon - b.lon || (a.alt ?? -1e9) - (b.alt ?? -1e9));
  const bySec = (xs: { t: number; v: number }[]) => xs.filter((x) => finite(x.v)).sort((a, b) => a.t - b.t || a.v - b.v).map((x) => ({ sec: Math.floor(x.t / 1000), v: x.v }));
  const hr = bySec(input.hr), power = bySec(input.power), cadence = bySec(input.cadence);
  const distance = [...input.distance].filter((d) => d.e > d.s && finite(d.m) && d.m >= 0).sort((a, b) => a.s - b.s || a.e - b.e || a.m - b.m);

  // The record timeline: one per second of the route, else one per second with a reading, else start and end.
  const points = new Map<number, { lat: number; lon: number; alt: number | null }>();
  for (const p of route) {
    const sec = Math.floor(p.t / 1000);
    if (sec < S || sec > E || points.has(sec)) continue;
    points.set(sec, { lat: p.lat, lon: p.lon, alt: p.alt });
  }
  let secs = [...points.keys()];
  if (!secs.length) secs = [...new Set([...hr, ...power, ...cadence].map((x) => x.sec).filter((x) => x >= S && x <= E))];
  secs.sort((a, b) => a - b);
  if (!secs.length) secs = S === E ? [S] : [S, E];

  const hasRoute = points.size > 0;
  const hasAlt = [...points.values()].some((p) => p.alt !== null);
  const fields: Field[] = [[253, U32]];
  if (hasRoute) fields.push([0, S32], [1, S32]);
  if (hasAlt) fields.push([78, U32]);
  if (hr.length) fields.push([3, U8]);
  if (cadence.length) fields.push([4, U8]);
  if (distance.length) fields.push([5, U32]);
  if (power.length) fields.push([7, U16]);

  // Timer events: start, stop_all/start around each pause, stop_all at the end.
  const pauses = [...input.pauses]
    .map((p) => ({ s: Math.max(p.startMs, input.startMs), e: Math.min(p.endMs, input.endMs) }))
    .filter((p) => p.e > p.s).sort((a, b) => a.s - b.s || a.e - b.e);
  const events: { sec: number; type: number }[] = [{ sec: S, type: 0 }];
  for (const p of pauses) events.push({ sec: Math.floor(p.s / 1000), type: 4 }, { sec: Math.floor(p.e / 1000), type: 0 });
  events.push({ sec: E, type: 4 });
  const pausedMs = pauses.reduce((a, p) => a + (p.e - p.s), 0);
  const elapsedMs = input.endMs - input.startMs;
  const timerMs = Math.max(0, elapsedMs - pausedMs);

  const w = new Writer();
  for (let i = 0; i < 14; i++) w.u8(0);
  w.define(0, 0, [[0, ENUM], [1, U16], [2, U16], [4, U32]]);
  w.data(0, [4, MANUFACTURER_DEVELOPMENT, 0, fitTime(S)]);
  w.define(1, 23, [[253, U32], [0, U8], [2, U16], [27, STRING]]);
  w.data(1, [fitTime(S), 0, MANUFACTURER_DEVELOPMENT, PRODUCT_NAME]);
  w.define(2, 21, [[253, U32], [0, ENUM], [1, ENUM]]);
  w.define(3, 20, fields);

  const cursors = { hr: { i: -1 }, power: { i: -1 }, cadence: { i: -1 } };
  let ev = 0, lastDist = 0;
  for (const t of secs) {
    while (ev < events.length && events[ev]!.sec <= t) { w.data(2, [fitTime(events[ev]!.sec), 0, events[ev]!.type]); ev++; }
    const values: (number | null)[] = [fitTime(t)];
    const p = points.get(t);
    if (hasRoute) values.push(p ? round(p.lat * SEMICIRCLES) : null, p ? round(p.lon * SEMICIRCLES) : null);
    if (hasAlt) values.push(p && p.alt !== null ? fit((p.alt + 500) * 5, 0, 0xfffffffe) : null);
    if (hr.length) values.push(fit(holdValue(hr, t, HOLD_S.hr, cursors.hr), 0, 254));
    if (cadence.length) values.push(fit(holdValue(cadence, t, HOLD_S.cadence, cursors.cadence), 0, 254));
    if (distance.length) { lastDist = Math.max(lastDist, distanceAt(distance, t * 1000)); values.push(clamp(round(lastDist * 100), 0, 0xfffffffe)); }
    if (power.length) values.push(fit(holdValue(power, t, HOLD_S.power, cursors.power), 0, 65534));
    w.data(3, values);
  }
  while (ev < events.length) { w.data(2, [fitTime(events[ev]!.sec), 0, events[ev]!.type]); ev++; }

  const tot = input.totals;
  const dist = fit(tot.distanceM === null ? null : tot.distanceM * 100, 0, 0xfffffffe);
  const kcal = fit(tot.kcal, 0, 65534);
  const ascent = fit(tot.ascentM, 0, 65534);
  const avgHr = fit(tot.avgHr, 0, 254);
  const maxHr = fit(tot.maxHr, 0, 254);
  const end = fitTime(E);
  w.define(4, 19, [[253, U32], [254, U16], [0, ENUM], [1, ENUM], [2, U32], [7, U32], [8, U32], [9, U32], [11, U16], [15, U8], [16, U8], [21, U16], [25, ENUM], [39, ENUM]]);
  w.data(4, [end, 0, 9, 1, fitTime(S), elapsedMs, timerMs, dist, kcal, avgHr, maxHr, ascent, input.sport, input.subSport]);
  w.define(5, 18, [[253, U32], [254, U16], [0, ENUM], [1, ENUM], [2, U32], [5, ENUM], [6, ENUM], [7, U32], [8, U32], [9, U32], [11, U16], [16, U8], [17, U8], [22, U16], [25, U16], [26, U16]]);
  w.data(5, [end, 0, 8, 1, fitTime(S), input.sport, input.subSport, elapsedMs, timerMs, dist, kcal, avgHr, maxHr, ascent, 0, 1]);
  w.define(6, 34, [[253, U32], [0, U32], [1, U16], [2, ENUM], [3, ENUM], [4, ENUM], [5, U32]]);
  w.data(6, [end, timerMs, 1, 0, 26, 1, end + input.tzOffsetS]);

  const bytes = w.bytes;
  const dataSize = bytes.length - 14;
  const header = [14, 0x20, 21223 & 0xff, 21223 >>> 8, dataSize & 0xff, (dataSize >>> 8) & 0xff, (dataSize >>> 16) & 0xff, (dataSize >>> 24) & 0xff, 0x2e, 0x46, 0x49, 0x54];
  const hcrc = fitCrc(header);
  header.push(hcrc & 0xff, hcrc >>> 8);
  header.forEach((b, i) => { bytes[i] = b; });
  const crc = fitCrc(bytes);
  bytes.push(crc & 0xff, crc >>> 8);
  return Uint8Array.from(bytes);
}

export interface SportRule { sport: number; subSport: number; indoorSubSport: number }
const SPORTS = sportsJson as { unsupported: string[]; unsupportedIndoor: string[]; sports: Record<string, SportRule> };

/** FIT sport and sub-sport for an Apple workout name, or null when it is not supported in the pilot. */
export function fitSport(actName: string, indoor: boolean): { sport: number; subSport: number } | null {
  if (SPORTS.unsupported.includes(actName) || (indoor && SPORTS.unsupportedIndoor.includes(actName))) return null;
  const r = SPORTS.sports[actName];
  if (!r) return { sport: 0, subSport: 0 };
  return { sport: r.sport, subSport: indoor ? r.indoorSubSport : r.subSport };
}

export type FitProblem = 'unreadable' | 'not_activity' | 'start_mismatch' | 'length_mismatch' | 'sport_mismatch' | 'distance_mismatch';

/** What the file must agree with: the workout as KROK synced it. */
export interface FitExpectation { startMs: number; endMs: number; actName: string; indoor: boolean; distanceM: number | null }

/** Reads the file with Garmin's official decoder and compares its session with the synced workout. */
/** One record of a checked file (for the title and the KROK line): Unix ms, cumulative metres, altitude. */
export interface FitTrackPoint { t: number; d: number | null; alt: number | null }

export function checkFit(bytes: Uint8Array, want: FitExpectation): { ok: true; records: number; track: FitTrackPoint[] } | { ok: false; problem: FitProblem } {
  let messages: Record<string, Record<string, unknown>[]>;
  try {
    const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
    if (!decoder.isFIT() || !decoder.checkIntegrity()) return { ok: false, problem: 'unreadable' };
    const out = decoder.read({ convertTypesToStrings: false, convertDateTimesToDates: false, includeUnknownData: false, mergeHeartRates: false });
    if (out.errors.length) return { ok: false, problem: 'unreadable' };
    messages = out.messages as typeof messages;
  } catch {
    return { ok: false, problem: 'unreadable' };
  }
  const fileId = messages.fileIdMesgs?.[0], session = messages.sessionMesgs?.[0];
  if (!fileId || fileId.type !== 4 || !session || (messages.sessionMesgs?.length ?? 0) !== 1 || !messages.activityMesgs?.length) return { ok: false, problem: 'not_activity' };
  const start = (Number(session.startTime) + FIT_EPOCH_S) * 1000;
  if (Math.abs(start - want.startMs) > 2_000) return { ok: false, problem: 'start_mismatch' };
  const elapsedMs = Number(session.totalElapsedTime) * 1000;
  if (Math.abs(elapsedMs - (want.endMs - want.startMs)) > 2_000) return { ok: false, problem: 'length_mismatch' };
  const sport = fitSport(want.actName, want.indoor);
  if (!sport || session.sport !== sport.sport || session.subSport !== sport.subSport) return { ok: false, problem: 'sport_mismatch' };
  if (want.distanceM !== null) {
    const got = typeof session.totalDistance === 'number' ? session.totalDistance : null;
    if (got === null || Math.abs(got - want.distanceM) > Math.max(10, want.distanceM * 0.01)) return { ok: false, problem: 'distance_mismatch' };
  }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const track = (messages.recordMesgs ?? []).flatMap((r) => {
    const t = num(r.timestamp);
    return t === null ? [] : [{ t: (t + FIT_EPOCH_S) * 1000, d: num(r.distance), alt: num(r.enhancedAltitude) ?? num(r.altitude) }];
  });
  return { ok: true, records: messages.recordMesgs?.length ?? 0, track };
}
