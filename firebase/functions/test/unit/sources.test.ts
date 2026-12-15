import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { purgeCategoryData } from '../../src/account.js';
import { compactType, finishReconcile } from '../../src/jobs/maintenance.js';
import { planLegacyCleanup } from '../../src/jobs/legacy.js';
import { getDailyContext, getTrainingLoad } from '../../src/query/health.js';
import { getWorkout, getWorkouts, getWorkoutSeries, workoutSplits } from '../../src/query/workouts.js';
import { extType, purgeProvider, putRecords, type PutArgs, type SourceWorkout } from '../../src/sources/store.js';
import { deps, makeEnv, upload, type Env } from '../helpers/memory.js';

const MIN = 60_000;
const W = 'HKWorkoutTypeIdentifier';
const t0 = Date.UTC(2024, 5, 20, 7);
const NOW = Date.UTC(2024, 5, 21, 12);
const WATCH_ID = '11111111-1111-4111-8111-111111111111';
const STRAVA_ID = '22222222-2222-4222-8222-222222222222';
const GYM_ID = '33333333-3333-4333-8333-333333333333';

const env0 = () => {
  const env = makeEnv(NOW);
  env.meta.connections.set(`${env.uid}/polar`, 1);
  return env;
};
const store = (env: Env) => ({ meta: env.meta, data: env.data, now: () => env.now });
const put = (env: Env, a: Partial<PutArgs>) => putRecords(store(env), { uid: env.uid, provider: 'polar', label: 'Polar', connVersion: 1, generation: 1, window: { start: 0, end: env.now }, ...a });
const polarRun = (o: Partial<SourceWorkout> = {}): SourceWorkout => ({ providerId: 'r1', s: t0 + MIN, e: t0 + 51 * MIN, actName: 'Running', sport: 'RUNNING', dur: 3000, dist: 10_050, en: 520, hrAvg: 151, hrMax: 176, metrics: { cardio_load: 88 }, ...o });

/** The Watch run (Apple Health) and Strava's copy of it. */
async function appleRun(env: Env, withStrava = true) {
  const base = { k: 'w', s: t0, e: t0 + 50 * MIN, act: 37, actName: 'Running', dur: 3000, en: 500, dist: 10_000 };
  await upload(env, { type: W, caughtUp: true }, [
    { ...base, id: WATCH_ID, hrAvg: 150, hrMax: 175, src: 'Apple Watch', bid: 'com.apple.health.W', dev: 'Watch' },
    ...(withStrava ? [{ ...base, id: STRAVA_ID, s: t0 + 2 * MIN, hrAvg: 150, src: 'Strava', bid: 'com.strava.stravaride' }] : []),
  ]);
}
const list = async (env: Env) => getWorkouts(deps(env), { start_date: '2024-06-20', end_date: '2024-06-20', timezone: 'UTC' });

describe('another service\'s storage area', () => {
  it('stores a service\'s workouts in its own type and lists them labelled, deduped with Apple Health', async () => {
    const env = env0();
    await appleRun(env);
    expect(await put(env, { workouts: [polarRun()] })).toMatchObject({ workout: 'published' });
    expect(await env.meta.getManifest(env.uid, extType('polar', 'workout'))).toMatchObject({ connVersion: 1, records: 1 });
    expect((await env.meta.getManifest(env.uid, W))!.records).toBe(2);
    const r = await list(env);
    // Three recordings of one run (Watch, Strava, Polar read directly): the Watch is kept, the others are named.
    expect(r.count).toBe(1);
    expect((r.workouts as Record<string, unknown>[])[0]).toMatchObject({
      id: WATCH_ID, source: 'Apple Watch',
      // In start order: Polar started a minute after the Watch, Strava two.
      also_recorded_as: [{ id: 'polar:r1', source: 'Polar', has: ['provider_metrics'] }, { id: STRAVA_ID, source: 'Strava' }],
    });
    expect(r.coverage.map((c) => c.type)).toEqual(['Workouts', 'polar workouts']);
    expect(r.complete).toBe(true);
  });

  it('lists a service\'s own workout with source_kind "service" when nothing else recorded it, and says where it came from', async () => {
    const env = env0();
    await put(env, { workouts: [polarRun({ providerId: 'row1', actName: 'Rowing', sport: 'INDOOR_ROWING' })] });
    const r = await list(env);
    expect(r.workouts).toEqual([expect.objectContaining({ id: 'polar:row1', source: 'Polar', source_kind: 'service', activity: 'Rowing', distance_km: 10.05, raw_data: 'none' })]);
    expect(r.notes.join(' ')).toMatch(/read by KROK directly from that service/);
  });

  it('attaches strength sets from the service to the Apple Health workout instead of choosing between them', async () => {
    const env = env0();
    await upload(env, { type: W, caughtUp: true }, [{ k: 'w', id: GYM_ID, s: t0, e: t0 + 60 * MIN, act: 50, actName: 'Functional Strength Training', dur: 3600, en: 300, hrAvg: 120, hrMax: 160, src: 'Apple Watch', bid: 'com.apple.health.W', dev: 'Watch' }]);
    const sets = [{ exercise: 'Back Squat', reps: 5, weightKg: 100 }, { exercise: 'Back Squat', reps: 5, weightKg: 105 }];
    await put(env, { workouts: [{ providerId: 'g1', s: t0 + 2 * MIN, e: t0 + 58 * MIN, actName: 'Traditional Strength Training', sport: 'strength', sets }] });
    const r = await list(env);
    expect(r.workouts).toEqual([expect.objectContaining({ id: GYM_ID, also_recorded_as: [{ id: 'polar:g1', source: 'Polar', has: ['strength_sets'] }] })]);
    const kept = await getWorkout(deps(env), { workout_id: GYM_ID, timezone: 'UTC' });
    expect(kept.other_recordings).toEqual([{ id: 'polar:g1', source: 'Polar', strength_sets: sets }]);
    expect(kept.workout).toMatchObject({ avg_hr: 120, duration_min: 60 });
    const copy = await getWorkout(deps(env), { workout_id: 'polar:g1', timezone: 'UTC' });
    expect(copy).toMatchObject({ listed_as: { id: GYM_ID, source: 'Apple Watch' }, service_summary: { sport: 'strength', strength_sets: sets } });
    expect(copy.notes.join(' ')).toMatch(/read by KROK directly from Polar/);
  });

  it('answers raw-data tools on a service workout plainly instead of "still uploading"', async () => {
    const env = env0();
    await put(env, { workouts: [polarRun()] });
    await expect(getWorkoutSeries(deps(env), { workout_id: 'polar:r1', stream: 'HeartRate' })).rejects.toThrow(/read directly from polar, and KROK has no raw data/);
    await expect(workoutSplits(deps(env), { workout_id: 'polar:r1' })).rejects.toThrow(/no raw data/);
  });

  it('counts a session recorded by the Watch, Strava and a service once in training load, and a service-only session once', async () => {
    const args = { end_date: '2024-06-20', days: 7, resting_hr: 55, max_hr: 190 };
    const apple = env0();
    await appleRun(apple, false);
    const all = env0();
    await appleRun(all);
    await put(all, { workouts: [polarRun()] });
    const [a, b] = [await getTrainingLoad(deps(apple), args), await getTrainingLoad(deps(all), args)];
    expect((b.current as { load: number }).load).toBe((a.current as { load: number }).load);
    expect(b.notes.join(' ')).toMatch(/2 duplicate recording\(s\)/);
    const only = env0();
    await put(only, { workouts: [polarRun()] });
    expect((await getTrainingLoad(deps(only), args)).current).toMatchObject({ load: expect.any(Number) });
    expect(((await getTrainingLoad(deps(only), args)).current as { load: number }).load).toBeGreaterThan(0);
  });

  it('applies edits and deletions from the service, latest version first', async () => {
    const env = env0();
    await put(env, { workouts: [polarRun(), polarRun({ providerId: 'r2', s: t0 + 300 * MIN, e: t0 + 330 * MIN })] });
    env.now += 1000;
    await put(env, { workouts: [polarRun({ dist: 10_200 })], removedIds: ['r2'] });
    const r = await list(env);
    expect(r.workouts).toEqual([expect.objectContaining({ id: 'polar:r1', distance_km: 10.2 })]);
  });

  it('an edit that moves a workout into another month replaces it there too (each month asked separately)', async () => {
    const env = env0();
    const june15 = Date.UTC(2024, 5, 15, 7);
    const july1 = Date.UTC(2024, 6, 1, 0, 30);
    await put(env, { workouts: [polarRun({ s: june15, e: june15 + 50 * MIN })] });
    env.now += 1000;
    // The user corrects a wrongly dated entry at the service: now 1 July, another monthly partition.
    await put(env, { workouts: [polarRun({ s: july1, e: july1 + 50 * MIN })] });
    const month = (start_date: string, end_date: string) => getWorkouts(deps(env), { start_date, end_date, timezone: 'UTC' });
    expect((await month('2024-06-10', '2024-06-20')).count).toBe(0);
    expect((await month('2024-07-01', '2024-07-31')).workouts).toEqual([expect.objectContaining({ id: 'polar:r1', start: '2024-07-01 00:30' })]);
  });
});

describe('connection fencing', () => {
  it('discards a write from a connection that was replaced or removed, and deletes what it wrote', async () => {
    const env = env0();
    env.meta.connections.set(`${env.uid}/polar`, 2);
    expect(await put(env, { workouts: [polarRun()] })).toMatchObject({ workout: 'discarded' });
    env.meta.connections.delete(`${env.uid}/polar`);
    expect(await put(env, { connVersion: 2, workouts: [polarRun()] })).toMatchObject({ workout: 'discarded' });
    expect(await env.data.list(`data/${env.uid}/`)).toEqual([]);
    expect(await env.meta.getManifest(env.uid, extType('polar', 'workout'))).toBeNull();
  });

  it('discards a write after account deletion started', async () => {
    const env = env0();
    env.meta.users.get(env.uid)!.deleting = true;
    expect(await put(env, { workouts: [polarRun()] })).toMatchObject({ workout: 'discarded' });
    expect(await env.data.list(`data/${env.uid}/`)).toEqual([]);
  });

  it('keeps a reconnect\'s data when the old connection\'s purge runs after it', async () => {
    const env = env0();
    await put(env, { workouts: [polarRun()] });
    // The user disconnects (connection 1 is being cleaned up) and connects again before the cleanup finishes.
    env.meta.connections.set(`${env.uid}/polar`, 2);
    await put(env, { connVersion: 2, workouts: [polarRun({ providerId: 'r9' })] });
    await purgeProvider(env, env.uid, 'polar', 1);
    expect((await list(env)).workouts).toEqual([expect.objectContaining({ id: 'polar:r9' })]);
    expect((await env.data.list(`data/${env.uid}/`)).every((p) => p.includes('/c2/'))).toBe(true);
    // A first publish of the newer connection replaced connection 1's manifest.
    expect(await env.meta.getManifest(env.uid, extType('polar', 'workout'))).toMatchObject({ connVersion: 2, records: 1 });
  });

  it('a purge removes only that service', async () => {
    const env = env0();
    env.meta.connections.set(`${env.uid}/concept2`, 1);
    await appleRun(env, false);
    await put(env, { workouts: [polarRun()], days: [{ day: '2024-06-20', m: { restingHr: 49 } }] });
    await putRecords(store(env), { uid: env.uid, provider: 'concept2', label: 'Concept2', connVersion: 1, generation: 1, workouts: [polarRun({ providerId: 'c1', actName: 'Rowing', sport: 'rower', s: t0 + 200 * MIN, e: t0 + 230 * MIN })] });
    await purgeProvider(env, env.uid, 'polar', 1);
    expect((await list(env)).workouts).toEqual([expect.objectContaining({ id: WATCH_ID }), expect.objectContaining({ id: 'concept2:c1' })]);
    expect(await env.meta.getManifest(env.uid, extType('polar', 'daily'))).toBeNull();
    expect((await env.data.list(`data/${env.uid}/`)).some((p) => p.includes('ext.polar'))).toBe(false);
  });
});

describe('the phone\'s jobs never touch another service\'s area', () => {
  it('a phone reconcile that removes every Apple Health workout leaves the service\'s workouts', async () => {
    const env = env0();
    await appleRun(env, false);
    await put(env, { workouts: [polarRun()] });
    const rid = randomUUID();
    await upload(env, { type: W, mode: 'reconcile', reconcileId: rid, reconcileDone: true, caughtUp: true }, []);
    expect(await finishReconcile({ meta: env.meta, data: env.data }, env.uid, W, rid)).toBe(1);
    expect((await list(env)).workouts).toEqual([expect.objectContaining({ id: 'polar:r1' })]);
  });

  it('a service\'s day never overwrites or merges into the Apple Health day', async () => {
    const env = env0();
    await upload(env, { type: '_daily', mode: 'stats', window: { start: 0, end: env.now } }, [{ k: 'day', day: '2024-06-20', m: { restingHr: 51, steps: 12034 } }]);
    await put(env, { days: [{ day: '2024-06-20', m: { restingHr: 47, hrvRmssd: 62, polar_nightly_recharge_status: 'OK' } }] });
    const r = await getDailyContext(deps(env), { start_date: '2024-06-20', end_date: '2024-06-20' });
    expect(r.days).toEqual([{ date: '2024-06-20', restingHr: 51, steps: 12034 }]);
    expect(r.other_sources).toEqual([{ source: 'Polar', days: [{ date: '2024-06-20', restingHr: 47, hrvRmssd: 62, polar_nightly_recharge_status: 'OK' }] }]);
    expect(r.notes.join(' ')).toMatch(/never add or average them together/);
    const rolled = await getDailyContext(deps(env), { start_date: '2024-06-17', end_date: '2024-06-23', rollup: 'week', metrics: ['restingHr'] });
    expect(rolled.periods).toEqual([{ period: '2024-06-17', days_with_data: 1, restingHr: 51 }]);
    expect(rolled.other_sources).toEqual([{ source: 'Polar', periods: [{ period: '2024-06-17', days_with_data: 1, restingHr: 47 }] }]);
    // A newer version of the service's day replaces it whole.
    env.now += 1000;
    await put(env, { days: [{ day: '2024-06-20', m: { restingHr: 48 } }] });
    expect((await getDailyContext(deps(env), { start_date: '2024-06-20', end_date: '2024-06-20' })).other_sources).toEqual([{ source: 'Polar', days: [{ date: '2024-06-20', restingHr: 48 }] }]);
  });

  it('a stale service with no days in the range still has its coverage entry and makes the answer incomplete', async () => {
    const env = env0();
    await upload(env, { type: '_daily', mode: 'stats', window: { start: 0, end: env.now } }, [{ k: 'day', day: '2024-06-21', m: { restingHr: 51 } }]);
    await put(env, { days: [{ day: '2024-06-18', m: { restingHr: 47 } }], window: { start: 0, end: env.now } });
    env.now += 2 * 86_400_000;
    await upload(env, { type: '_daily', mode: 'stats', window: { start: 0, end: env.now } }, [{ k: 'day', day: '2024-06-23', m: { restingHr: 50 } }]);
    const r = await getDailyContext(deps(env), { start_date: '2024-06-23', end_date: '2024-06-23' });
    expect(r).not.toHaveProperty('other_sources');
    expect(r.coverage.map((c) => c.type)).toEqual(expect.arrayContaining(['polar daily']));
    expect(r.complete).toBe(false);
    expect(r.notes.join(' ')).toMatch(/KROK last checked polar daily more than a day ago/);
  });

  it('without other services every answer is unchanged (no other_sources, no service note)', async () => {
    const env = env0();
    await appleRun(env);
    await upload(env, { type: '_daily', mode: 'stats', window: { start: 0, end: env.now } }, [{ k: 'day', day: '2024-06-20', m: { restingHr: 51 } }]);
    const d = await getDailyContext(deps(env), { start_date: '2024-06-20', end_date: '2024-06-20' });
    expect(d).not.toHaveProperty('other_sources');
    const r = await list(env);
    expect(r.notes.join(' ')).not.toMatch(/source_kind/);
    expect(r.coverage.map((c) => c.type)).toEqual(['Workouts']);
  });

  it('compaction keeps a service\'s files in its connection folder, so a purge still removes them', async () => {
    const env = env0();
    for (let i = 0; i < 10; i++) {
      env.now += 1000;
      await put(env, { workouts: [polarRun({ providerId: `r${i}`, s: t0 + i * 120 * MIN, e: t0 + (i * 120 + 30) * MIN }), polarRun({ providerId: 'same', dist: 1000 + i })] });
    }
    const type = extType('polar', 'workout');
    expect((await env.meta.getManifest(env.uid, type))!.fragmented).toBe(true);
    expect(await compactType({ meta: env.meta, data: env.data }, env.uid, type)).toBe(1);
    const files = (await env.meta.getManifest(env.uid, type))!.files['2024-06']!;
    expect(files).toHaveLength(1);
    expect(files[0]!.path).toMatch(new RegExp(`^data/${env.uid}/ext\\.polar\\.workout/c1/2024-06/compact-`));
    const r = await getWorkouts(deps(env), { start_date: '2024-06-20', end_date: '2024-06-21', timezone: 'UTC' });
    expect((r.workouts as { id: string; distance_km: number }[]).find((w) => w.id === 'polar:same')?.distance_km).toBe(1.009);
    await purgeProvider(env, env.uid, 'polar', 1);
    expect(await env.data.list(`data/${env.uid}/`)).toEqual([]);
  });

  it('the legacy cleanup and a consent-category switch-off leave the service\'s data alone', async () => {
    const env = env0();
    await put(env, { workouts: [polarRun()], days: [{ day: '2024-06-20', m: { restingHr: 47 } }] });
    expect((await planLegacyCleanup(env, env.uid)).types).toEqual([]);
    for (const c of ['nutrition', 'cycle', 'profile']) await purgeCategoryData(env, env.uid, c);
    expect((await list(env)).count).toBe(1);
  });

  it('rejects bad provider slugs, ids and days', async () => {
    const env = env0();
    await expect(put(env, { provider: 'Polar/x' })).rejects.toThrow(/bad provider slug/);
    await expect(put(env, { workouts: [polarRun({ providerId: 'a/b' })] })).rejects.toThrow(/bad provider workout id/);
    await expect(put(env, { days: [{ day: '2024-6-1', m: {} }] })).rejects.toThrow(/bad day/);
  });
});
