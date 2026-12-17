/**
 * Converts an on-device KROK FIT file + WorkoutFacts into a MapMyFitness v7.1 POST /v7.1/workout/ payload.
 * Uses @garmin/fitsdk Decoder (docs/integrations/plans/mapmyfitness.md).
 *
 * Units in MapMyFitness v7.1:
 *  - metabolic_energy_total: integer joules (kcal * 4184)
 *  - position lat/lng: degrees (FIT semicircles * 180 / 2^31)
 *  - position elevation: meters
 *  - distance: monotonically non-decreasing meters
 *  - active_time_total / elapsed_time_total: integer seconds
 *  - speed: meters/second, cadence: rpm/spm, power: watts, heartrate: bpm
 * Read-only server fields (estimated_steps_total, source, source_manufacturer, source_name) are omitted.
 */
import { Decoder, Stream } from '@garmin/fitsdk';
import type { WorkoutFacts } from '../strava/upload.js';

const FIT_EPOCH_S = 631_065_600;
const SEMICIRCLE_TO_DEG = 180 / 2_147_483_648;
const KCAL_TO_JOULES = 4184;

export interface MmfPositionPoint {
  lat: number;
  lng: number;
  elevation?: number;
}

export interface MmfWorkoutPayload {
  name: string;
  start_datetime: string;
  start_locale_timezone: string;
  privacy: string;
  reference_key: string;
  activity_type: string;
  aggregates: Record<string, number>;
  time_series?: {
    position?: [number, MmfPositionPoint][];
    distance?: [number, number][];
    heartrate?: [number, number][];
    speed?: [number, number][];
    cadence?: [number, number][];
    power?: [number, number][];
    timer_stop?: [number, number][];
  };
}

export function mapMmfActivityTypeHref(actName: string, indoor: boolean): string {
  const n = actName.trim().toLowerCase();
  let id = 19; // Generic workout fallback
  if (n === 'running') id = indoor ? 25 : 16;
  else if (n === 'cycling' || n === 'hand cycling') id = indoor ? 36 : 11;
  else if (n === 'walking') id = 9;
  else if (n === 'hiking' || n === 'climbing' || n === 'mountaineering') id = 24;
  else if (n === 'swimming') id = 15;
  else if (n === 'rowing') id = 60;
  else if (n === 'traditional strength training' || n === 'functional strength training') id = 41;
  return `/v7.1/activity_type/${id}/`;
}

function normalizeTimeZone(tz: string | null | undefined): string {
  if (!tz || !tz.trim()) return 'UTC';
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz.trim() });
    return tz.trim();
  } catch {
    return 'UTC';
  }
}

export function formatMmfIsoUtc(ms: number): string {
  return new Date(Math.trunc(ms)).toISOString().replace(/\.\d{3}Z$/, 'Z');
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

const finiteNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const round1 = (v: number): number => Math.round(v * 10) / 10;

export function convertFitToMapMyFitness(
  fit: Buffer,
  workoutId: string,
  target: Pick<WorkoutFacts, 's' | 'e' | 'actName' | 'tz' | 'distM'>,
  indoor: boolean,
): MmfWorkoutPayload | null {
  let messages: Record<string, Record<string, unknown>[]>;
  try {
    const decoder = new Decoder(Stream.fromByteArray(Array.from(fit)));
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

  const session = (messages.sessionMesgs ?? [])[0];
  const sessionStartMs = decodeFitTimeMs(session?.startTime);
  const startMs = sessionStartMs !== undefined && Number.isFinite(sessionStartMs) ? sessionStartMs : target.s;

  const position: [number, MmfPositionPoint][] = [];
  const distance: [number, number][] = [];
  const heartrate: [number, number][] = [];
  const speed: [number, number][] = [];
  const cadence: [number, number][] = [];
  const power: [number, number][] = [];
  const timerStop: [number, number][] = [];

  let lastDist = -1;
  let hrSum = 0; let hrCnt = 0; let hrMin = Infinity; let hrMax = -Infinity;
  let spdSum = 0; let spdCnt = 0; let spdMin = Infinity; let spdMax = -Infinity;
  let cadSum = 0; let cadCnt = 0; let cadMin = Infinity; let cadMax = -Infinity;
  let pwrSum = 0; let pwrCnt = 0; let pwrMin = Infinity; let pwrMax = -Infinity;

  for (const rec of messages.recordMesgs ?? []) {
    const recMs = decodeFitTimeMs(rec.timestamp);
    if (recMs === undefined) continue;
    const offset = Math.max(0, round3((recMs - startMs) / 1000));

    const latSemi = finiteNum(rec.positionLat);
    const lngSemi = finiteNum(rec.positionLong);
    if (latSemi !== undefined && lngSemi !== undefined && latSemi !== 0x7fffffff && lngSemi !== 0x7fffffff) {
      const lat = Math.round(latSemi * SEMICIRCLE_TO_DEG * 1_000_000) / 1_000_000;
      const lng = Math.round(lngSemi * SEMICIRCLE_TO_DEG * 1_000_000) / 1_000_000;
      if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0)) {
        const pt: MmfPositionPoint = { lat, lng };
        const alt = finiteNum(rec.enhancedAltitude ?? rec.altitude);
        if (alt !== undefined && alt >= -500 && alt <= 9000) {
          pt.elevation = round1(alt);
        }
        position.push([offset, pt]);
      }
    }

    const distVal = finiteNum(rec.distance);
    if (distVal !== undefined && distVal >= 0 && distVal <= 5_000_000) {
      const mono = round3(Math.max(lastDist, distVal));
      lastDist = mono;
      distance.push([offset, mono]);
    }

    const hr = finiteNum(rec.heartRate);
    if (hr !== undefined && hr >= 20 && hr <= 260) {
      const h = Math.round(hr);
      heartrate.push([offset, h]);
      hrSum += h; hrCnt++;
      if (h < hrMin) hrMin = h;
      if (h > hrMax) hrMax = h;
    }

    const spd = finiteNum(rec.enhancedSpeed ?? rec.speed);
    if (spd !== undefined && spd >= 0 && spd <= 100) {
      const s = round3(spd);
      speed.push([offset, s]);
      spdSum += s; spdCnt++;
      if (s < spdMin) spdMin = s;
      if (s > spdMax) spdMax = s;
    }

    const cad = finiteNum(rec.cadence);
    if (cad !== undefined && cad >= 0 && cad <= 300) {
      const c = Math.round(cad);
      cadence.push([offset, c]);
      cadSum += c; cadCnt++;
      if (c < cadMin) cadMin = c;
      if (c > cadMax) cadMax = c;
    }

    const pwr = finiteNum(rec.power);
    if (pwr !== undefined && pwr >= 0 && pwr <= 5000) {
      const p = Math.round(pwr);
      power.push([offset, p]);
      pwrSum += p; pwrCnt++;
      if (p < pwrMin) pwrMin = p;
      if (p > pwrMax) pwrMax = p;
    }
  }

  let pausedAtMs: number | undefined;
  for (const ev of messages.eventMesgs ?? []) {
    if (ev.event !== 0) continue; // 0 = timer
    const evMs = decodeFitTimeMs(ev.timestamp);
    if (evMs === undefined) continue;
    if (ev.eventType === 1 || ev.eventType === 2 || ev.eventType === 4) {
      if (pausedAtMs === undefined) pausedAtMs = evMs;
    } else if (ev.eventType === 0 && pausedAtMs !== undefined) {
      const pauseDur = round3((evMs - pausedAtMs) / 1000);
      if (pauseDur > 0) {
        timerStop.push([Math.max(0, round3((pausedAtMs - startMs) / 1000)), pauseDur]);
      }
      pausedAtMs = undefined;
    }
  }

  const fallbackSec = Math.max(1, Math.round((target.e - target.s) / 1000));
  const rawElapsed = finiteNum(session?.totalElapsedTime);
  const rawActive = finiteNum(session?.totalTimerTime);
  const activeTimeTotal = Math.max(1, Math.round(rawActive ?? rawElapsed ?? fallbackSec));
  const elapsedTimeTotal = Math.max(activeTimeTotal, Math.round(rawElapsed ?? activeTimeTotal));

  const aggregates: Record<string, number> = {
    active_time_total: activeTimeTotal,
    elapsed_time_total: elapsedTimeTotal,
  };

  const sessionDist = finiteNum(session?.totalDistance);
  const distanceTotal = sessionDist !== undefined && sessionDist > 0
    ? sessionDist
    : lastDist > 0
      ? lastDist
      : (target.distM ?? 0) > 0
        ? target.distM!
        : undefined;
  if (distanceTotal !== undefined && distanceTotal > 0) {
    aggregates.distance_total = round3(distanceTotal);
  }

  const kcal = finiteNum(session?.totalCalories);
  if (kcal !== undefined && kcal > 0 && kcal <= 100_000) {
    aggregates.metabolic_energy_total = Math.round(kcal * KCAL_TO_JOULES);
  }

  const sHrMin = finiteNum(session?.minHeartRate) ?? (hrCnt > 0 ? hrMin : undefined);
  const sHrMax = finiteNum(session?.maxHeartRate) ?? (hrCnt > 0 ? hrMax : undefined);
  const sHrAvg = finiteNum(session?.avgHeartRate) ?? (hrCnt > 0 ? hrSum / hrCnt : undefined);
  if (sHrMin !== undefined && sHrMin >= 20 && sHrMin <= 260) aggregates.heartrate_min = Math.round(sHrMin);
  if (sHrMax !== undefined && sHrMax >= 20 && sHrMax <= 260) aggregates.heartrate_max = Math.round(sHrMax);
  if (sHrAvg !== undefined && sHrAvg >= 20 && sHrAvg <= 260) aggregates.heartrate_avg = Math.round(sHrAvg);

  const sSpdMin = spdCnt > 0 ? spdMin : undefined;
  const sSpdMax = finiteNum(session?.enhancedMaxSpeed ?? session?.maxSpeed) ?? (spdCnt > 0 ? spdMax : undefined);
  const sSpdAvg = finiteNum(session?.enhancedAvgSpeed ?? session?.avgSpeed) ?? (spdCnt > 0 ? spdSum / spdCnt : undefined);
  if (sSpdMin !== undefined && sSpdMin >= 0 && sSpdMin <= 100) aggregates.speed_min = round3(sSpdMin);
  if (sSpdMax !== undefined && sSpdMax >= 0 && sSpdMax <= 100) aggregates.speed_max = round3(sSpdMax);
  if (sSpdAvg !== undefined && sSpdAvg >= 0 && sSpdAvg <= 100) aggregates.speed_avg = round3(sSpdAvg);

  const sCadMin = cadCnt > 0 ? cadMin : undefined;
  const sCadMax = finiteNum(session?.maxCadence) ?? (cadCnt > 0 ? cadMax : undefined);
  const sCadAvg = finiteNum(session?.avgCadence) ?? (cadCnt > 0 ? cadSum / cadCnt : undefined);
  if (sCadMin !== undefined && sCadMin >= 0 && sCadMin <= 300) aggregates.cadence_min = Math.round(sCadMin);
  if (sCadMax !== undefined && sCadMax >= 0 && sCadMax <= 300) aggregates.cadence_max = Math.round(sCadMax);
  if (sCadAvg !== undefined && sCadAvg >= 0 && sCadAvg <= 300) aggregates.cadence_avg = Math.round(sCadAvg);

  const sPwrMin = pwrCnt > 0 ? pwrMin : undefined;
  const sPwrMax = finiteNum(session?.maxPower) ?? (pwrCnt > 0 ? pwrMax : undefined);
  const sPwrAvg = finiteNum(session?.avgPower) ?? (pwrCnt > 0 ? pwrSum / pwrCnt : undefined);
  if (sPwrMin !== undefined && sPwrMin >= 0 && sPwrMin <= 5000) aggregates.power_min = Math.round(sPwrMin);
  if (sPwrMax !== undefined && sPwrMax >= 0 && sPwrMax <= 5000) aggregates.power_max = Math.round(sPwrMax);
  if (sPwrAvg !== undefined && sPwrAvg >= 0 && sPwrAvg <= 5000) aggregates.power_avg = Math.round(sPwrAvg);

  const timeSeries: NonNullable<MmfWorkoutPayload['time_series']> = {};
  if (position.length > 0) timeSeries.position = position;
  if (distance.length > 0) timeSeries.distance = distance;
  if (heartrate.length > 0) timeSeries.heartrate = heartrate;
  if (speed.length > 0) timeSeries.speed = speed;
  if (cadence.length > 0) timeSeries.cadence = cadence;
  if (power.length > 0) timeSeries.power = power;
  if (timerStop.length > 0) timeSeries.timer_stop = timerStop;

  return {
    name: target.actName || 'Workout',
    start_datetime: formatMmfIsoUtc(startMs),
    start_locale_timezone: normalizeTimeZone(target.tz),
    privacy: '/v7.1/privacy_option/0/',
    reference_key: `krok-${workoutId}`,
    activity_type: mapMmfActivityTypeHref(target.actName, indoor),
    aggregates,
    ...(Object.keys(timeSeries).length > 0 ? { time_series: timeSeries } : {}),
  };
}
