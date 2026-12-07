import { describe, expect, it } from 'vitest';
import { computeInsightsProfile, dedupeWorkouts, weekOf, type UsageFacts } from '../../src/insights/profile.js';
import type { WorkoutRow } from '../../src/query/lookup.js';
import { deps, makeEnv, upload, type Env } from '../helpers/memory.js';

const W = 'HKWorkoutTypeIdentifier';
const H = 3_600_000;
const usage: UsageFacts = { signedUpAt: 1, lastActiveAt: 2, assistants: ['chatgpt'], appVersion: '1.5.0', region: 'EU', osMajor: 18, questionsPerWeek: [], topics: { sleep: 2 }, appOpens28d: 3 };
const stats = (env: Env, type = '_daily') => ({ type, schema: 2 as const, mode: 'stats' as const, window: { start: 0, end: env.now } });
const day = (env: Env, back: number) => new Date(env.now - back * 86_400_000).toISOString().slice(0, 10);

async function seed(env: Env) {
  env.meta.users.get(env.uid)!.categories = ['core', 'profile', 'nutrition', 'cycle'];
  await upload(env, { type: '_events_profile', schema: 2 }, [{ k: 'ev', ty: 'Profile', s: [env.now], ids: ['profile'], meta: [{ dob: '1990-05-01', sex: 'male', wheelchair: false }] }]);
  await upload(env, stats(env), [0, 1, 2, 3, 4, 5, 6].map((b) => ({
    k: 'day', day: day(env, b), m: { bodyMassKg: 70 + b * 0.1, sleepAsleepMin: 420, restingHr: 50, ...(b === 3 ? {} : { steps: 10_000 }), ...(b === 0 ? { heightM: 1.8, vo2max: 52.4 } : {}) },
  })));
  await upload(env, stats(env, '_daily_nutrition'), [{ k: 'day', day: day(env, 1), m: { proteinG: 120 } }]);
  // 2024-06-26 (Wednesday): the same run from the Watch and from a phone app, then a ride the next day.
  const run = Date.UTC(2024, 5, 26, 10);
  await upload(env, { type: W, caughtUp: true }, [
    { k: 'w', id: 'run-watch', s: run, e: run + 50 * 60_000, act: 37, actName: 'Running', dur: 3000, dist: 10_000, hrAvg: 150, src: "Someone's Apple Watch", bid: 'com.apple.health.ABC', dev: 'Watch' },
    { k: 'w', id: 'run-app', s: run + 60_000, e: run + 49 * 60_000, act: 37, actName: 'Running', dur: 2880, dist: 9_800, src: 'Strava', bid: 'com.strava.run' },
    { k: 'w', id: 'ride', s: run + 24 * H, e: run + 25 * H, act: 13, actName: 'Cycling', dur: 3600, dist: 30_000, src: 'Wahoo', bid: 'com.wahoo.fitness' },
  ]);
}

describe('insights profile', () => {
  it('summarizes body, training, health and sources, counting a duplicated run once', async () => {
    const env = makeEnv();
    await seed(env);
    const p = await computeInsightsProfile(deps(env), 'abc123', usage);
    expect(p.about).toEqual({ age: 34, sex: 'male', heightCm: 180 });
    expect(p.body.weightKg).toEqual({ date: '2024-06-30', value: 70 });
    expect(p.training.duplicatesRemoved).toBe(1);
    const week = p.training.weeks.at(-1)!;
    expect(week.week).toBe('2024-06-24');
    expect(week.sports).toEqual(expect.arrayContaining([
      { sport: 'Running', sessions: 1, km: 10, hours: 0.8 },
      { sport: 'Cycling', sessions: 1, km: 30, hours: 1 },
    ]));
    expect(p.training.runningWeekly.at(-1)).toEqual({ week: '2024-06-24', km: 10, paceMinPerKm: 5, avgHr: 150 });
    expect(p.health.steps.last28d).toEqual({ value: 10_000, daysWithData: 6, ofDays: 28 });
    expect(p.health.sleepHours.last28d.value).toBe(7);
    expect(p.health.vo2max.latest).toEqual({ date: '2024-06-30', value: 52.4 });
    expect(p.sources.apps).toEqual(expect.arrayContaining([{ name: 'Apple Watch (Workout app)', count: 1 }, { name: 'Wahoo', count: 1 }]));
    const text = JSON.stringify(p);
    expect(text).not.toContain('Someone');
    expect(text).not.toContain('proteinG');
    expect(text).not.toContain('Strava');
  });

  it('leaves missing data missing, never zero', async () => {
    const env = makeEnv();
    const p = await computeInsightsProfile(deps(env), 'empty', usage);
    expect(p.about).toEqual({ age: null, sex: null, heightCm: null });
    expect(p.body.weightKg).toBeNull();
    expect(p.health.steps.last28d).toEqual({ value: null, daysWithData: 0, ofDays: 28 });
    expect(p.health.restingHr.weekly.every((w) => w.value === null)).toBe(true);
    expect(p.training.runningWeekly.every((w) => w.km === null)).toBe(true);
    expect(p.training.weeks.every((w) => w.sports.length === 0)).toBe(true);
  });

  it('does not read age or sex when the profile category is off', async () => {
    const env = makeEnv();
    await seed(env);
    env.meta.users.get(env.uid)!.categories = ['core'];
    const p = await computeInsightsProfile(deps(env), 'x', usage);
    expect(p.about.age).toBeNull();
    expect(p.about.sex).toBeNull();
  });
});

describe('dedupeWorkouts', () => {
  const w = (id: string, s: number, min: number, extra: Partial<WorkoutRow> = {}, actName = 'Running'): WorkoutRow =>
    ({ id, s, e: s + min * 60_000, startLocal: '', endLocal: '', src: null, bid: null, dev: null, extra: { actName, dur: min * 60 }, ...extra });
  it('keeps the Watch recording, else the longer one, and leaves different sports alone', () => {
    expect(dedupeWorkouts([w('phone', 0, 60), w('watch', 60_000, 50, { dev: 'Watch' })]).map((x) => x.id)).toEqual(['watch']);
    expect(dedupeWorkouts([w('short', 0, 30), w('long', 0, 40)]).map((x) => x.id)).toEqual(['long']);
    expect(dedupeWorkouts([w('run', 0, 30), w('ride', 0, 30, {}, 'Cycling')])).toHaveLength(2);
    expect(dedupeWorkouts([w('a', 0, 30), w('b', 25 * 60_000, 30)])).toHaveLength(2);
  });
});

describe('weekOf', () => {
  it('gives the Monday of the week', () => {
    expect(weekOf('2024-06-30')).toBe('2024-06-24');
    expect(weekOf('2024-06-24')).toBe('2024-06-24');
  });
});
