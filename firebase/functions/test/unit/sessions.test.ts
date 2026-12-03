import { describe, expect, it } from 'vitest';
import { resolveSessions, sameSession, sourceLabel, type SessionWorkout } from '../../src/query/sessions.js';

const T = Date.UTC(2024, 5, 20, 7, 0);
const MIN = 60_000;
const w = (id: string, startMin: number, durMin: number, o: Partial<SessionWorkout> = {}): SessionWorkout => ({
  id, s: T + startMin * MIN, e: T + (startMin + durMin) * MIN, act: 37, actName: 'Running', durSec: durMin * 60, distM: durMin * 200,
  src: 'Apple Watch', bid: 'com.apple.health', dev: 'Watch7,1', ...o,
});
const ids = (r: ReturnType<typeof resolveSessions>) => r.sessions.map((s) => [s.primary.id, ...s.others.map((o) => o.id)]);

describe('session resolver', () => {
  it('merges a Watch and a Garmin recording of one run despite different starts and pauses', () => {
    const watch = w('watch', 0, 60);
    const garmin = w('garmin', 1.5, 55, { e: T + 63 * MIN, distM: 11_600, src: 'Connect', bid: 'com.garmin.connect.mobile', dev: 'Forerunner 265' });
    expect(sameSession(watch, garmin)).toBe(true);
    const r = resolveSessions([garmin, watch], new Map([['watch', 10], ['garmin', 5]]));
    expect(ids(r)).toEqual([['watch', 'garmin']]);
    expect(r.copyOf.get('garmin')).toBe('watch');
  });

  it('keeps the copy with the richest raw data, then the one with a distance', () => {
    const a = w('a', 0, 60, { distM: null });
    const b = w('b', 1, 60);
    expect(ids(resolveSessions([a, b]))).toEqual([['b', 'a']]);
    expect(ids(resolveSessions([a, b], new Map([['a', 100]])))).toEqual([['a', 'b']]);
  });

  it('never hides a warm-up recorded inside a longer run, but flags it', () => {
    const run = w('run', 0, 60);
    const warmup = w('warmup', 0, 10);
    const r = resolveSessions([run, warmup]);
    expect(ids(r)).toEqual([['run'], ['warmup']]);
    expect(r.possible.get('run')).toEqual(['warmup']);
  });

  it('keeps a triathlon and its separately recorded legs apart', () => {
    const tri = w('tri', 0, 120, { act: 82, actName: 'Swim Bike Run' });
    const swim = w('swim', 0, 30, { act: 46, actName: 'Swimming' });
    const bike = w('bike', 31, 60, { act: 13, actName: 'Cycling' });
    const run = w('run', 92, 28);
    const r = resolveSessions([tri, swim, bike, run]);
    expect(r.sessions).toHaveLength(4);
    expect(r.copyOf.size).toBe(0);
    expect(r.possible.size).toBe(0);
  });

  it('keeps a brick session with overlapping timers as two workouts', () => {
    const bike = w('bike', 0, 60, { act: 13, actName: 'Cycling' });
    const run = w('run', 59, 30);
    expect(resolveSessions([bike, run]).sessions).toHaveLength(2);
  });

  it('does not chain three back-to-back starts into one session', () => {
    const a = w('a', 0, 30);
    const b = w('b', 2.5, 30);
    const c = w('c', 5, 30);
    const r = resolveSessions([a, b, c]);
    expect(ids(r)).toEqual([['a', 'b'], ['c']]);
  });

  it('merges a Strava phone recording and a Watch recording of the same ride', () => {
    const watch = w('watch', 0, 90, { act: 13, actName: 'Cycling', distM: 40_000 });
    const strava = w('strava', 0.5, 88, { act: 13, actName: 'Cycling', distM: 40_400, src: 'Strava', bid: 'com.strava.stravaride', dev: null });
    expect(ids(resolveSessions([watch, strava]))).toEqual([['watch', 'strava']]);
  });

  it('does not merge different sports or distances too far apart', () => {
    expect(sameSession(w('a', 0, 60), w('b', 0, 60, { act: 13, actName: 'Cycling' }))).toBe(false);
    expect(sameSession(w('a', 0, 60, { distM: 12_000 }), w('b', 0, 60, { distM: 10_000 }))).toBe(false);
    expect(sameSession(w('a', 0, 60), w('b', 0, 45))).toBe(false);
    expect(sameSession(w('walk', 0, 60, { act: 52, actName: 'Walking' }), w('hike', 1, 60, { act: 24, actName: 'Hiking' }))).toBe(true);
  });

  it('labels Garmin Connect copies as Garmin with the watch model, never the phone', () => {
    expect(sourceLabel({ src: 'Connect', bid: 'com.garmin.connect.mobile', dev: 'Forerunner 265' })).toBe('Garmin Forerunner 265');
    expect(sourceLabel({ src: 'Connect', bid: 'com.garmin.connect.mobile', dev: 'iPhone15,2' })).toBe('Garmin');
    expect(sourceLabel({ src: 'Connect', bid: 'com.garmin.connect.mobile', dev: null })).toBe('Garmin');
    expect(sourceLabel({ src: 'Apple Watch', bid: 'com.apple.health', dev: 'Watch7,1' })).toBe('Apple Watch');
  });
});
