import { describe, expect, it } from 'vitest';
import { detailOf, duplicateOf, familyOf, isAppleWatch, recordingOf, type Recording } from '../../src/query/dedupe.js';
import { getNutritionLog, getTrainingLoad } from '../../src/query/health.js';
import { raceDistanceM } from '../../src/query/race.js';
import { getWorkouts } from '../../src/query/workouts.js';
import { deps, makeEnv, upload, type Env } from '../helpers/memory.js';

const MIN = 60_000;
const t0 = Date.UTC(2024, 5, 20, 7);
const rec = (o: Partial<Recording> & { id: string }): Recording => {
  const source = o.source === undefined ? 'Apple Watch' : o.source;
  return { s: t0, e: t0 + 50 * MIN, activity: 'Running', source, recorder: source ?? o.id, tier: source === 'Apple Watch' ? 0 : 2, detail: 30, ...o };
};

describe('one workout recorded by two sources', () => {
  it('keeps the Watch recording and drops the phone-app copy', () => {
    expect(duplicateOf([rec({ id: 'strava', source: 'Strava', detail: 40 }), rec({ id: 'watch' })])).toEqual(new Map([['strava', 'watch']]));
  });
  it('without a Watch, keeps the recording with more detail', () => {
    expect(duplicateOf([rec({ id: 'a', source: 'Strava', detail: 10 }), rec({ id: 'b', source: 'Nike Run Club', detail: 21 })])).toEqual(new Map([['a', 'b']]));
  });
  it('never merges two sessions of one source, different activities, or a small overlap', () => {
    expect(duplicateOf([rec({ id: 'a' }), rec({ id: 'b', s: t0 + 10 * MIN })]).size).toBe(0);
    expect(duplicateOf([rec({ id: 'a' }), rec({ id: 'b', source: 'Strava', activity: 'Cycling' })]).size).toBe(0);
    expect(duplicateOf([rec({ id: 'a' }), rec({ id: 'b', source: 'Strava', s: t0 + 40 * MIN, e: t0 + 90 * MIN })]).size).toBe(0);
  });
});

async function twoCopies(env: Env) {
  const base = { k: 'w', s: t0, e: t0 + 50 * MIN, act: 37, actName: 'Running', dur: 3000, en: 500, dist: 10_000, bid: 'x' };
  await upload(env, { type: 'HKWorkoutTypeIdentifier', caughtUp: true }, [
    { ...base, id: 'watch-run-aaaaaaaa', hrAvg: 150, hrMax: 175, src: 'Apple Watch', dev: 'Watch' },
    // The copy has heart rate too, so counting it would visibly double the load.
    { ...base, id: 'strava-run-aaaaaaa', s: t0 + MIN, hrAvg: 150, src: 'Strava', bid: 'com.strava.stravaride' },
  ]);
}

describe('workout list and training load count it once', () => {
  it('get_workouts lists the Watch recording and names the other copy', async () => {
    const env = makeEnv(Date.UTC(2024, 5, 21, 12));
    await twoCopies(env);
    const r = await getWorkouts(deps(env), { start_date: '2024-06-20', end_date: '2024-06-20', timezone: 'UTC' });
    expect(r.count).toBe(1);
    expect((r.workouts as unknown[])[0]).toMatchObject({ id: 'watch-run-aaaaaaaa', also_recorded_as: [{ id: 'strava-run-aaaaaaa', source: 'Strava' }] });
    expect(r.notes.join(' ')).toMatch(/Never add the copies together/);
  });
  it('get_training_load adds the load once', async () => {
    const one = makeEnv(Date.UTC(2024, 5, 21, 12));
    await upload(one, { type: 'HKWorkoutTypeIdentifier', caughtUp: true }, [{ k: 'w', id: 'watch-run-aaaaaaaa', s: t0, e: t0 + 50 * MIN, act: 37, actName: 'Running', dur: 3000, en: 500, dist: 10_000, hrAvg: 150, hrMax: 175, src: 'Apple Watch', bid: 'x', dev: 'Watch' }]);
    const both = makeEnv(Date.UTC(2024, 5, 21, 12));
    await twoCopies(both);
    const args = { end_date: '2024-06-20', days: 7, resting_hr: 55, max_hr: 190 };
    const [a, b] = [await getTrainingLoad(deps(one), args), await getTrainingLoad(deps(both), args)];
    expect((b.current as { load: number }).load).toBe((a.current as { load: number }).load);
    expect(b.notes.join(' ')).toMatch(/counted once/);
  });
});

describe('nutrition log keeps every logged food', () => {
  it('adds up foods logged in the same minute instead of keeping only the last', async () => {
    const env = makeEnv(Date.UTC(2024, 5, 21, 12));
    env.meta.users.get(env.uid)!.categories = ['core', 'nutrition'];
    const at = Date.UTC(2024, 5, 20, 8, 0, 10);
    await upload(env, { type: '_events_nutrition', schema: 2 }, [
      { k: 'ev', ty: 'DietaryCarbohydrates', u: 'g', src: 'MyFitnessPal', s: [at, at + 20_000], v: [40, 25] },
    ]);
    const log = await getNutritionLog(deps(env), { start_date: '2024-06-20', end_date: '2024-06-20', timezone: 'UTC' });
    expect(log.entries).toEqual([expect.objectContaining({ 'Carbohydrates (g)': 65 })]);
    expect(log).toMatchObject({ truncated: false, total_entries: 1 });
  });
});

describe('race distance', () => {
  it('reads known races and clear names, and never takes a half marathon for a marathon', () => {
    expect(raceDistanceM('chicago-marathon-2026', 'Chicago Marathon')).toBe(42_195);
    expect(raceDistanceM('berlin-half-marathon-2027', 'Berlin Half Marathon')).toBe(21_097.5);
    expect(raceDistanceM('boston-2027', 'Boston Marathon')).toBe(42_195);
    expect(raceDistanceM('turkey-trot-5k', 'Turkey Trot')).toBe(5_000);
    expect(raceDistanceM('city-10k', 'City 10K')).toBe(10_000);
    expect(raceDistanceM('comrades-2027', 'Comrades Ultra Marathon')).toBeNull();
    expect(raceDistanceM('mystery-race', 'Spring Classic')).toBeNull();
  });
});

describe('the shared duplicate rule (two and three sources)', () => {
  const H = 60 * MIN;
  const watch = (id: string, o: Partial<Recording> = {}) => rec({ id, source: 'Apple Watch', recorder: 'com.apple.health.W', tier: 0, ...o });
  const phone = (id: string, o: Partial<Recording> = {}) => rec({ id, source: 'Strava', recorder: 'com.strava.stravaride', tier: 2, ...o });
  const service = (id: string, o: Partial<Recording> = {}) => rec({ id, source: 'Polar', recorder: 'provider:polar', tier: 1, ...o });

  it('ranks the Watch, then the service read directly, then the service\'s own Apple Health copy', () => {
    const polarCopy = rec({ id: 'polar-copy', source: 'Polar Flow', recorder: 'fi.polar.polarflow', tier: 2, detail: 99 });
    expect(duplicateOf([polarCopy, service('polar-direct', { detail: 50 }), watch('watch')])).toEqual(new Map([['polar-copy', 'watch'], ['polar-direct', 'watch']]));
    expect(duplicateOf([polarCopy, service('polar-direct', { detail: 1 })])).toEqual(new Map([['polar-copy', 'polar-direct']]));
  });

  it('matches activities of one family ("Functional" and "Traditional Strength Training") but not different sports', () => {
    expect(duplicateOf([watch('w', { activity: 'Functional Strength Training' }), phone('p', { activity: 'Traditional Strength Training' })])).toEqual(new Map([['p', 'w']]));
    expect(duplicateOf([watch('w', { activity: 'Running' }), phone('p', { activity: 'Cycling' })]).size).toBe(0);
  });

  it('matches a recording typed "Other" only from 80% overlap', () => {
    // 50-minute recordings: 39 minutes overlap is 78%, 41 minutes is 82%.
    expect(duplicateOf([watch('w'), phone('p', { activity: 'Other', s: t0 + 11 * MIN, e: t0 + 61 * MIN })]).size).toBe(0);
    expect(duplicateOf([watch('w'), phone('p', { activity: 'Other', s: t0 + 9 * MIN, e: t0 + 59 * MIN })])).toEqual(new Map([['p', 'w']]));
  });

  it('never merges one recorder\'s own overlapping sessions (a double, a multisport split)', () => {
    expect(duplicateOf([watch('a'), watch('b', { s: t0 + 5 * MIN })]).size).toBe(0);
    expect(duplicateOf([service('a'), service('b', { s: t0 + 5 * MIN })]).size).toBe(0);
  });

  it('keeps both Watch sessions when one phone recording covers them, and drops the phone copy once', () => {
    const warmup = watch('warmup', { s: t0, e: t0 + 20 * MIN });
    const run = watch('run', { s: t0 + 22 * MIN, e: t0 + H });
    const whole = phone('whole', { s: t0, e: t0 + H, detail: 99 });
    // The phone recording overlaps the run most: it is listed under the run.
    expect(duplicateOf([whole, warmup, run])).toEqual(new Map([['whole', 'run']]));
  });

  it('keeps one Watch session when a service split it in two, listing both halves under it', () => {
    const one = watch('one', { s: t0, e: t0 + H });
    const a = service('half-a', { s: t0, e: t0 + 30 * MIN });
    const b = service('half-b', { s: t0 + 30 * MIN, e: t0 + H });
    expect(duplicateOf([a, one, b])).toEqual(new Map([['half-a', 'one'], ['half-b', 'one']]));
  });

  it('keeps a recording that matches nothing kept, and still dedupes it against a third source', () => {
    // The Watch run, a phone copy overlapping it, and two later copies that only overlap each other and the phone copy.
    const w = watch('w', { s: t0, e: t0 + 30 * MIN });
    const p = phone('p', { s: t0 + 10 * MIN, e: t0 + H });
    const g = rec({ id: 'g', source: 'Garmin Connect', recorder: 'com.garmin.connect.mobile', tier: 2, s: t0 + 25 * MIN, e: t0 + H, detail: 10 });
    const n = rec({ id: 'n', source: 'Nike Run Club', recorder: 'com.nike.nikeplus', tier: 2, s: t0 + 26 * MIN, e: t0 + H, detail: 5 });
    expect(duplicateOf([w, p, g, n])).toEqual(new Map([['p', 'w'], ['n', 'g']]));
  });

  it('is deterministic whatever the input order', () => {
    const items = [watch('w'), phone('p'), service('s'), rec({ id: 'x', source: 'Nike', recorder: 'com.nike', tier: 2 })];
    const a = duplicateOf(items);
    expect(duplicateOf([...items].reverse())).toEqual(a);
    expect(a).toEqual(new Map([['p', 'w'], ['s', 'w'], ['x', 'w']]));
  });
});

describe('Apple Watch, recorder and detail from a stored row', () => {
  const row = (o: { src?: string | null; bid?: string | null; dev?: string | null; extra?: Record<string, unknown> }) =>
    recordingOf({ id: 'abcdefgh', s: t0, e: t0 + 50 * MIN, src: o.src ?? null, bid: o.bid ?? null, dev: o.dev ?? null, extra: o.extra ?? { actName: 'Running' } });

  it('counts only the Apple Watch as a Watch, by its device, not by a name containing "watch"', () => {
    expect(isAppleWatch('Watch', 'com.apple.health.1', 'Ann\'s Apple Watch')).toBe(true);
    expect(isAppleWatch('Watch7,1', 'com.workoutdoors.app.watchkitapp', 'WorkOutDoors')).toBe(true);
    expect(isAppleWatch(null, 'com.apple.health.1', 'Ann\'s Apple Watch')).toBe(true);
    expect(isAppleWatch('Pixel Watch 3', 'com.google.fit', 'Pixel Watch')).toBe(false);
    expect(isAppleWatch('ScanWatch', 'com.withings.wiScaleNG', 'Withings ScanWatch')).toBe(false);
    expect(isAppleWatch(null, 'com.garmin.connect.mobile', 'Garmin Watch')).toBe(false);
    expect(isAppleWatch('iPhone', 'com.apple.health.2', 'iPhone')).toBe(false);
  });

  it('gives a service row tier 1 and its own recorder; Apple Health rows by bundle id', () => {
    expect(row({ src: 'Polar', extra: { actName: 'Running', provider: 'polar' } })).toMatchObject({ tier: 1, recorder: 'provider:polar' });
    expect(row({ src: 'Strava', bid: 'com.strava.stravaride' })).toMatchObject({ tier: 2, recorder: 'com.strava.stravaride' });
    expect(row({ src: 'Apple Watch', bid: 'com.apple.health.W', dev: 'Watch' })).toMatchObject({ tier: 0 });
  });

  it('scores laps, splits and strength sets as detail', () => {
    expect(detailOf({ ev: [{ t: 1, type: 3 }] })).toBe(5);
    expect(detailOf({ laps: [{ i: 1 }] })).toBe(5);
    expect(detailOf({ sets: [{ exercise: 'Squat', reps: 5 }] })).toBe(5);
    expect(detailOf({ hrAvg: 140, dist: 1000, en: 50, stats: { HeartRate: {} } })).toBe(31);
    expect(familyOf('Hiking')).toBe(familyOf('Walking'));
  });
});
