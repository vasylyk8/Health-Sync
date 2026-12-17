/**
 * Read-only Suunto FIT workout decoder (@garmin/fitsdk).
 *
 * Extracts ONLY single-session summary metrics, up to 500 laps, and timer pause counts.
 * GPS coordinates (`positionLat`/`positionLong`, `startPosition*`, `endPosition*`, `nec*`, `swc*`)
 * and developer fields are NEVER read or persisted.
 */
import { Decoder, Stream } from '@garmin/fitsdk';
import type { SuuntoFitData, SuuntoFitSession, SuuntoLap } from './types.js';

const FIT_EPOCH_S = 631_065_600;
const MAX_FIT_BYTES = 32 * 1024 * 1024;
const MAX_LAPS = 500;
const MAX_DURATION_S = 14 * 86_400;
const MAX_DISTANCE_M = 5_000_000;
const MAX_KCAL = 100_000;

const round2 = (v: number): number => Math.round(v * 100) / 100;

function finiteInRange(v: unknown, lo: number, hi: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  if (v < lo || v > hi) return undefined;
  return round2(v);
}

function posInRange(v: unknown, lo: number, hi: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  if (v <= lo || v > hi) return undefined;
  return round2(v);
}

function decodeFitTimeMs(v: unknown): number | undefined {
  if (v instanceof Date) {
    const ms = v.getTime();
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
    return (v + FIT_EPOCH_S) * 1000;
  }
  return undefined;
}

export function decodeSuuntoFit(bytes: Uint8Array): SuuntoFitData | null {
  if (!bytes.length || bytes.length > MAX_FIT_BYTES) return null;
  let messages: Record<string, Record<string, unknown>[]>;
  try {
    const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
    if (!decoder.isFIT() || !decoder.checkIntegrity()) return null;
    const out = decoder.read({
      convertTypesToStrings: false,
      convertDateTimesToDates: false,
      expandSubFields: false,
      expandComponents: false,
      applyScaleAndOffset: true,
      includeUnknownData: false,
      mergeHeartRates: false,
    });
    if (out.errors.length) return null;
    messages = out.messages as typeof messages;
  } catch {
    return null;
  }

  const fileId = messages.fileIdMesgs?.[0];
  if (fileId && typeof fileId.type === 'number' && fileId.type !== 4) {
    return null;
  }

  let session: SuuntoFitSession | null = null;
  const sessionList = messages.sessionMesgs ?? [];
  if (sessionList.length === 1) {
    const raw = sessionList[0]!;
    const speedRaw = raw.enhancedAvgSpeed ?? raw.avgSpeed;
    const cal = posInRange(raw.totalCalories, 0, MAX_KCAL);
    session = {
      startTimeMs: decodeFitTimeMs(raw.startTime),
      durationSec: posInRange(raw.totalTimerTime, 0, MAX_DURATION_S),
      elapsedSec: posInRange(raw.totalElapsedTime, 0, MAX_DURATION_S),
      distanceM: finiteInRange(raw.totalDistance, 0, MAX_DISTANCE_M),
      totalCaloriesKcal: cal,
      avgHrBpm: finiteInRange(raw.avgHeartRate, 20, 260),
      maxHrBpm: finiteInRange(raw.maxHeartRate, 20, 260),
      avgSpeedMps: finiteInRange(speedRaw, 0, 100),
      avgPowerW: finiteInRange(raw.avgPower, 0, 5000),
      totalAscentM: finiteInRange(raw.totalAscent, 0, 100_000),
    };
  }

  const laps: SuuntoLap[] = [];
  for (const [idx, raw] of (messages.lapMesgs ?? []).slice(0, MAX_LAPS).entries()) {
    const speedRaw = raw.enhancedAvgSpeed ?? raw.avgSpeed;
    const lap: SuuntoLap = { lapIndex: idx + 1 };
    const startTimeMs = decodeFitTimeMs(raw.startTime);
    if (startTimeMs !== undefined && startTimeMs >= 946_684_800_000) lap.startTimeMs = Math.round(startTimeMs);
    const dur = finiteInRange(raw.totalTimerTime ?? raw.totalElapsedTime, 0, MAX_DURATION_S);
    if (dur !== undefined) lap.durationSec = dur;
    const dist = finiteInRange(raw.totalDistance, 0, MAX_DISTANCE_M);
    if (dist !== undefined) lap.distanceM = dist;
    const cal = finiteInRange(raw.totalCalories, 0, MAX_KCAL);
    if (cal !== undefined) lap.caloriesKcal = cal;
    const avgHr = finiteInRange(raw.avgHeartRate, 20, 260);
    if (avgHr !== undefined) lap.avgHrBpm = avgHr;
    const maxHr = finiteInRange(raw.maxHeartRate, 20, 260);
    if (maxHr !== undefined) lap.maxHrBpm = maxHr;
    const pwr = finiteInRange(raw.avgPower, 0, 5000);
    if (pwr !== undefined) lap.avgPowerW = pwr;
    const spd = finiteInRange(speedRaw, 0, 100);
    if (spd !== undefined) lap.avgSpeedMps = spd;
    const asc = finiteInRange(raw.totalAscent, 0, 100_000);
    if (asc !== undefined) lap.totalAscentM = asc;
    if (Object.keys(lap).length > 1) laps.push(lap);
  }

  // Timer stop events: FIT event=0 (timer), eventType=1 (stop) or 4 (stop_all)
  let pauseCount = 0;
  for (const ev of messages.eventMesgs ?? []) {
    if (ev.event === 0 && (ev.eventType === 1 || ev.eventType === 4)) {
      pauseCount++;
    }
  }
  // Subtract final workout end stop if there was at least 1 stop and pauseCount > 0, or keep exact timer stop count bounded
  if (pauseCount > 0 && (messages.sessionMesgs?.length ?? 0) >= 1) {
    pauseCount = Math.max(0, pauseCount - 1);
  }

  return { session, laps, pauseCount };
}
