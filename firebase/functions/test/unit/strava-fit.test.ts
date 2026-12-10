import { readFileSync } from 'node:fs';
import { Decoder, Stream } from '@garmin/fitsdk';
import { describe, expect, it } from 'vitest';
import { checkFit, encodeFit, FIT_EPOCH_S, fitCrc, fitSport, type FitInput } from '../../src/strava/fit.js';

const shared = (name: string) => JSON.parse(readFileSync(new URL(`../../../../shared/${name}`, import.meta.url), 'utf8')) as unknown;
const FIXTURES = shared('strava-fit-fixtures.json') as { cases: { name: string; input: FitInput; fitBase64: string }[] };
const SPORTS = shared('strava-sports.json') as { unsupported: string[]; sports: Record<string, { sport: number; subSport: number; indoorSubSport: number }> };

function decode(bytes: Uint8Array) {
  const d = new Decoder(Stream.fromByteArray(Array.from(bytes)));
  expect(d.isFIT()).toBe(true);
  expect(d.checkIntegrity()).toBe(true);
  const out = d.read({ convertTypesToStrings: false, convertDateTimesToDates: false });
  expect(out.errors).toEqual([]);
  return out.messages as unknown as Record<string, Record<string, number>[]>;
}

describe('FIT reference encoder, read back by Garmin\'s official decoder', () => {
  for (const c of FIXTURES.cases) {
    it(c.name, () => {
      // The committed bytes are what this encoder produces today (regenerate with npm run fit-fixtures).
      const bytes = encodeFit(c.input);
      expect(Buffer.from(bytes).toString('base64')).toBe(c.fitBase64);
      const m = decode(bytes);
      const s = m.sessionMesgs![0]!;
      expect(m.fileIdMesgs![0]!.type).toBe(4);
      expect(s.sport).toBe(c.input.sport);
      expect(s.subSport).toBe(c.input.subSport);
      expect(s.startTime + FIT_EPOCH_S).toBe(Math.floor(c.input.startMs / 1000));
      expect(s.totalElapsedTime).toBeCloseTo((c.input.endMs - c.input.startMs) / 1000, 3);
      if (c.input.totals.distanceM !== null) expect(s.totalDistance).toBeCloseTo(c.input.totals.distanceM, 2);
      else expect(s.totalDistance).toBeUndefined();
      expect(m.activityMesgs![0]!.localTimestamp).toBe(m.activityMesgs![0]!.timestamp + c.input.tzOffsetS);
      // Records in time order, distance never goes down, no value outside its range.
      const recs = m.recordMesgs!;
      expect(recs.length).toBeGreaterThan(0);
      for (let i = 1; i < recs.length; i++) {
        expect(recs[i]!.timestamp).toBeGreaterThan(recs[i - 1]!.timestamp);
        if (recs[i]!.distance !== undefined) expect(recs[i]!.distance).toBeGreaterThanOrEqual(recs[i - 1]!.distance!);
      }
      for (const r of recs) {
        if (r.heartRate !== undefined) expect(r.heartRate).toBeLessThanOrEqual(254);
        if (r.positionLat !== undefined) expect(Math.abs(r.positionLat * 180 / 2 ** 31)).toBeLessThanOrEqual(90);
      }
    });
  }

  it('writes pauses as timer events and leaves them out of the moving time', () => {
    const c = FIXTURES.cases[0]!;
    const m = decode(encodeFit(c.input));
    expect(m.eventMesgs!.map((e) => [e.event, e.eventType])).toEqual([[0, 0], [0, 4], [0, 0], [0, 4]]);
    expect(m.sessionMesgs![0]!.totalTimerTime).toBeCloseTo((95_000 - 12_500) / 1000, 3);
  });

  it('holds a reading for a while, then leaves the field empty; impossible values stay empty', () => {
    const m = decode(encodeFit(FIXTURES.cases[2]!.input));
    const at = (sec: number) => m.recordMesgs!.find((r) => r.timestamp + FIT_EPOCH_S === Math.floor(FIXTURES.cases[2]!.input.startMs / 1000) + sec);
    expect(at(5)!.heartRate).toBe(100);
    expect(at(40)!.heartRate).toBeUndefined();
    expect(at(40)!.power).toBeUndefined();
    expect(at(6)!.power).toBe(210);
    expect(at(70)!.heartRate).toBeUndefined();
    expect(at(71)!.heartRate).toBe(0);
    expect(m.sessionMesgs![0]!.maxHeartRate).toBeUndefined();
  });

  it('computes the same CRC as Garmin', () => {
    const bytes = encodeFit(FIXTURES.cases[3]!.input);
    expect(fitCrc(bytes, 0, bytes.length - 2)).toBe(bytes[bytes.length - 2]! | (bytes[bytes.length - 1]! << 8));
    expect(fitCrc(bytes)).toBe(0);
  });
});

describe('FIT sports (shared with the phone)', () => {
  const appleNames = readFileSync(new URL('../../../../ios/HealthSync/Health/WorkoutNames.swift', import.meta.url), 'utf8')
    .match(/return "([^"\\]+)"/g)!.map((x) => x.slice(8, -1));

  it('names only real Apple workout names', () => {
    for (const name of [...Object.keys(SPORTS.sports), ...SPORTS.unsupported]) expect(appleNames).toContain(name);
  });

  it('maps every Apple workout name, indoor and outdoor', () => {
    for (const name of appleNames) {
      const unsupported = SPORTS.unsupported.includes(name);
      expect(fitSport(name, false) === null).toBe(unsupported);
    }
    expect(fitSport('Running', true)).toEqual({ sport: 1, subSport: 1 });
    expect(fitSport('Cycling', true)).toEqual({ sport: 2, subSport: 6 });
    expect(fitSport('Swimming', false)).toEqual({ sport: 5, subSport: 18 });
    expect(fitSport('Swimming', true)).toBeNull();
    expect(fitSport('Curling', false)).toEqual({ sport: 0, subSport: 0 });
  });
});

describe('checkFit', () => {
  const c = FIXTURES.cases[0]!;
  const want = { startMs: c.input.startMs, endMs: c.input.endMs, actName: 'Running', indoor: false, distanceM: 258.35 };
  const bytes = encodeFit(c.input);

  it('accepts the file of the synced workout', () => {
    expect(checkFit(bytes, want)).toMatchObject({ ok: true, records: 96, track: expect.any(Array) });
    const ok = checkFit(bytes, want) as { track: { t: number; d: number | null }[] };
    expect(ok.track).toHaveLength(96);
    expect(ok.track.every((p, i) => i === 0 || p.t >= ok.track[i - 1]!.t)).toBe(true);
    expect(checkFit(bytes, { ...want, distanceM: null })).toMatchObject({ ok: true });
  });

  it('refuses anything else', () => {
    expect(checkFit(bytes, { ...want, startMs: want.startMs + 5_000 })).toEqual({ ok: false, problem: 'start_mismatch' });
    expect(checkFit(bytes, { ...want, endMs: want.endMs + 5_000 })).toEqual({ ok: false, problem: 'length_mismatch' });
    expect(checkFit(bytes, { ...want, actName: 'Walking' })).toEqual({ ok: false, problem: 'sport_mismatch' });
    expect(checkFit(bytes, { ...want, indoor: true })).toEqual({ ok: false, problem: 'sport_mismatch' });
    expect(checkFit(bytes, { ...want, distanceM: 300 })).toEqual({ ok: false, problem: 'distance_mismatch' });
    expect(checkFit(bytes.slice(0, 200), want)).toEqual({ ok: false, problem: 'unreadable' });
    expect(checkFit(new Uint8Array(40), want)).toEqual({ ok: false, problem: 'unreadable' });
    const flipped = Uint8Array.from(bytes); flipped[100] ^= 1;
    expect(checkFit(flipped, want)).toEqual({ ok: false, problem: 'unreadable' });
  });
});
