import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { finishReconcile } from '../../src/jobs/maintenance.js';
import { getWorkouts } from '../../src/query/workouts.js';
import { limitedHistoryNote } from '../../src/query/common.js';
import { deps, makeEnv, upload } from '../helpers/memory.js';

// iOS 27 lets a person share only the "Past 30 Days" of Apple Health. Older data is then hidden from the phone, never
// deleted: the server must not delete what it already holds, and the tools must not call the hidden period empty.

const W = 'HKWorkoutTypeIdentifier';
const day = (d: number) => Date.UTC(2024, 5, d, 7);
const run = (id: string, d: number) => ({ k: 'w', id, s: day(d), e: day(d) + 3_600_000, act: 37, actName: 'Running', dur: 3600, dist: 10_000 });
const SHARED_FROM = Date.UTC(2024, 5, 10);
const ids = async (env: ReturnType<typeof makeEnv>, extra: object = {}) =>
  ((await getWorkouts({ ...deps(env), ...extra }, { start_date: '2024-06-01', end_date: '2024-06-30' })).workouts as { id: string }[]).map((w) => w.id).sort();

describe('limited Health history (iOS 27 "Past 30 Days")', () => {
  it('remembers what the phone last reported, and a batch made before a change cannot undo it', async () => {
    const env = makeEnv();
    await upload(env, { type: W, sharedFrom: SHARED_FROM, createdAt: env.now - 1000 }, [run('a', 20)]);
    expect((await env.meta.getUser(env.uid))!.healthAccess).toEqual({ from: SHARED_FROM, at: env.now - 1000 });
    // The person switched to All Recorded Data.
    await upload(env, { type: W, sharedFrom: null, createdAt: env.now }, []);
    expect((await env.meta.getUser(env.uid))!.healthAccess).toEqual({ from: null, at: env.now });
    // A batch queued before the switch arrives late.
    await upload(env, { type: W, sharedFrom: SHARED_FROM, createdAt: env.now - 500 }, []);
    expect((await env.meta.getUser(env.uid))!.healthAccess?.from).toBeNull();
    // An older app reports nothing: the stored value stays.
    await upload(env, { type: W }, []);
    expect((await env.meta.getUser(env.uid))!.healthAccess?.from).toBeNull();
  });

  it('never stores anything for a phone with all history shared (no write per batch)', async () => {
    const env = makeEnv();
    await upload(env, { type: W, sharedFrom: null }, [run('a', 20)]);
    expect((await env.meta.getUser(env.uid))!.healthAccess).toBeUndefined();
  });

  it('ignores a deletion of a workout older than the shared history, but applies one inside it', async () => {
    const env = makeEnv();
    await upload(env, { type: W }, [run('old', 2), run('new', 20)]);
    const res = await upload(env, { type: W, sharedFrom: SHARED_FROM }, [{ k: 'd', id: 'old' }, { k: 'd', id: 'new' }]);
    expect(res.result).toBe('published');
    expect(await ids(env)).toEqual(['old']);
  });

  it('a reconcile pass under limited history keeps older workouts it could not re-send', async () => {
    const env = makeEnv();
    await upload(env, { type: W }, [run('old', 2), run('deleted', 15), run('kept', 20)]);
    const rid = randomUUID();
    await upload(env, { type: W, mode: 'reconcile', reconcileId: rid, sharedFrom: SHARED_FROM }, [run('kept', 20)]);
    await upload(env, { type: W, mode: 'reconcile', reconcileId: rid, reconcileDone: true, caughtUp: true, sharedFrom: SHARED_FROM }, []);
    expect(await finishReconcile({ meta: env.meta, data: env.data }, env.uid, W, rid, SHARED_FROM)).toBe(1);
    expect(await ids(env)).toEqual(['kept', 'old']);
  });

  it('a reconcile pass from an older app falls back to the stored report', async () => {
    const env = makeEnv();
    await upload(env, { type: W, sharedFrom: SHARED_FROM }, [run('old', 2), run('deleted', 15), run('kept', 20)]);
    const rid = randomUUID();
    await upload(env, { type: W, mode: 'reconcile', reconcileId: rid }, [run('kept', 20)]);
    await upload(env, { type: W, mode: 'reconcile', reconcileId: rid, reconcileDone: true, caughtUp: true }, []);
    expect(await finishReconcile({ meta: env.meta, data: env.data }, env.uid, W, rid)).toBe(1);
    expect(await ids(env)).toEqual(['kept', 'old']);
  });

  it('with all history shared, a reconcile pass still removes what was deleted', async () => {
    const env = makeEnv();
    await upload(env, { type: W, sharedFrom: SHARED_FROM }, [run('old', 2), run('kept', 20)]);
    const rid = randomUUID();
    await upload(env, { type: W, mode: 'reconcile', reconcileId: rid, sharedFrom: null }, [run('kept', 20)]);
    await upload(env, { type: W, mode: 'reconcile', reconcileId: rid, reconcileDone: true, caughtUp: true, sharedFrom: null }, []);
    expect(await finishReconcile({ meta: env.meta, data: env.data }, env.uid, W, rid, null)).toBe(1);
    expect(await ids(env)).toEqual(['kept']);
  });

  it('tells the AI that the hidden period is not "no workouts", and marks a range reaching into it incomplete', async () => {
    const env = makeEnv();
    await upload(env, { type: W, caughtUp: true, window: { start: 0, end: env.now } }, [run('a', 20)]);
    const limited = { ...deps(env), sharedFrom: SHARED_FROM };
    const before = await getWorkouts(limited, { start_date: '2024-06-01', end_date: '2024-06-05' });
    expect(before.complete).toBe(false);
    expect(before.notes).toContain(limitedHistoryNote(SHARED_FROM));
    expect(before.coverage[0]).toMatchObject({ sharedFrom: new Date(SHARED_FROM).toISOString(), fullHistorySynced: false });

    // A range entirely inside the shared history is judged as before, with the note still there.
    const inside = await getWorkouts(limited, { start_date: '2024-06-11', end_date: '2024-06-30' });
    const plain = await getWorkouts(deps(env), { start_date: '2024-06-11', end_date: '2024-06-30' });
    expect(inside.complete).toBe(plain.complete);
    expect(inside.notes).toContain(limitedHistoryNote(SHARED_FROM));

    // All recorded data shared: nothing changes.
    expect((await getWorkouts({ ...deps(env), sharedFrom: null }, { start_date: '2024-06-01', end_date: '2024-06-05' })).notes.join(' ')).not.toContain('Past 30 Days');
  });

  it('names the exact taps to share the full history', () => {
    expect(limitedHistoryNote(SHARED_FROM)).toContain('2024-06-10');
    expect(limitedHistoryNote(SHARED_FROM)).toContain('Settings > Health > Data Access & Devices > KROK');
    expect(limitedHistoryNote(SHARED_FROM)).toContain('All Recorded Data');
  });
});
