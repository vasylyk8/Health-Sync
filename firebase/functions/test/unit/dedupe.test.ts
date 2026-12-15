import { describe, expect, it } from 'vitest';
import { duplicateOf, type Recording } from '../../src/query/dedupe.js';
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
