import { describe, expect, it, vi } from 'vitest';
import { log } from '../../src/log.js';
import { randomUUID } from 'node:crypto';
import { compactType, finishReconcile } from '../../src/jobs/maintenance.js';
import { getWorkouts } from '../../src/query/workouts.js';
import { deps, makeEnv, upload } from '../helpers/memory.js';

const HR = 'HKWorkoutTypeIdentifier';
const t = (h: number) => Date.UTC(2024, 5, 1, h);
const hr = (id: string, h: number, v = 60) => ({ k: 'w', id, s: t(h), e: t(h) + 60_000, act: 37, actName: 'Running', en: v });
const count = async (env: ReturnType<typeof makeEnv>) =>
  (await getWorkouts(deps(env), { start_date: '2024-06-01', end_date: '2024-06-01' })).count as number;

describe('finishReconcile', () => {
  it('tombstones records deleted while offline, but keeps records added during the pass', async () => {
    const env = makeEnv();
    await upload(env, { type: HR }, [hr('keep', 1), hr('gone', 2)]);
    const rid = randomUUID();
    await upload(env, { type: HR, mode: 'reconcile', reconcileId: rid }, [hr('keep', 1)]);
    // A new reading arrives through normal change capture during the reconcile pass.
    await upload(env, { type: HR }, [hr('new', 3)]);
    await upload(env, { type: HR, mode: 'reconcile', reconcileId: rid, reconcileDone: true, caughtUp: true }, []);
    expect(await finishReconcile({ meta: env.meta, data: env.data }, env.uid, HR, rid)).toBe(1);
    expect(await count(env)).toBe(2);
  });
});

describe('compactType', () => {
  it('merges partitions without changing query results', async () => {
    const env = makeEnv();
    for (let i = 0; i < 10; i++) await upload(env, { type: HR }, [hr(`x${i}`, i), hr('dup', 12, i)]);
    await upload(env, { type: HR }, [{ k: 'd', id: 'x0' }]);
    const before = await count(env);
    const man0 = (await env.meta.getManifest(env.uid, HR))!;
    expect(man0.fragmented).toBe(true);
    expect(await compactType({ meta: env.meta, data: env.data }, env.uid, HR)).toBe(1);
    const man = (await env.meta.getManifest(env.uid, HR))!;
    expect(man.files['2024-06']).toHaveLength(1);
    expect(man.fragmented).toBe(false);
    expect(await count(env)).toBe(before);
    expect(before).toBe(10); // 9 surviving x's + one deduplicated 'dup'
  });

  it('logs how many rows it read and kept (counts only), so a shrinking file can be told from lost data', async () => {
    const env = makeEnv();
    for (let i = 0; i < 4; i++) await upload(env, { type: HR }, [hr(`x${i}`, i), hr('dup', 12, i)]);
    const info = vi.spyOn(log, 'info');
    await compactType({ meta: env.meta, data: env.data }, env.uid, HR);
    const line = info.mock.calls.find((c) => c[0] === 'compacted')![1] as Record<string, number>;
    info.mockRestore();
    expect(line).toMatchObject({ count: 1, rowsIn: 8, rowsOut: 5 }); // 4 x's + one 'dup' kept; 3 older copies of 'dup' dropped
    expect(line.bytesIn).toBeGreaterThan(0);
    expect(line.bytesOut).toBeGreaterThan(0);
    expect(Object.keys(line).sort()).toEqual(['bytesIn', 'bytesOut', 'count', 'rowsIn', 'rowsOut', 'type', 'uid']);
  });
});
