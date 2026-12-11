/**
 * Reads a workout and the ones around it from the user's synced Apple Health data, so the upload relay decides from
 * the server's own copy rather than from what the phone says. Strava data never enters here.
 */
import { WORKOUT_TYPE } from '../ingest/batch.js';
import { rows } from '../query/common.js';
import { loadType, type QueryDeps } from '../query/context.js';
import { lit, withDuck } from '../query/duck.js';
import { SELECT_W, toWorkoutRow } from '../query/lookup.js';
import { classifySource } from './classify.js';
import type { PastWorkout } from './describe.js';
import type { WorkoutFacts, WorkoutLookup } from './upload.js';

const DAY = 86_400_000;
const AROUND = 3_600_000;
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

const facts = (r: ReturnType<typeof toWorkoutRow>): WorkoutFacts => ({
  id: r.id, s: r.s, e: r.e, actName: typeof r.extra.actName === 'string' ? r.extra.actName : 'Unknown', bid: r.bid,
  metadata: r.extra.md && typeof r.extra.md === 'object' ? (r.extra.md as Record<string, unknown>) : {},
  distM: typeof r.extra.dist === 'number' && Number.isFinite(r.extra.dist) ? r.extra.dist : null,
  tz: typeof r.extra.tz === 'string' ? r.extra.tz : null,
});

/** Apple Health began in 2014: nothing older exists. */
const HISTORY_START = Date.UTC(2014, 0, 1);

export class SyncedWorkoutLookup implements WorkoutLookup {
  constructor(private readonly queryDeps: (uid: string) => QueryDeps) {}

  async find(uid: string, workoutId: string, startHint: number) {
    const deps = this.queryDeps(uid);
    return withDuck(async (c, dir) => {
      // The phone's start time only chooses which monthly files to read; the facts come from the stored row.
      await loadType(c, dir, deps, WORKOUT_TYPE, [startHint - 2 * DAY, startHint + 2 * DAY], 'w', { what: 'raw', budget: { bytes: 0 } });
      const hit = await rows(c, `${SELECT_W('UTC')} WHERE id = ${lit(workoutId)} AND k = 'w' LIMIT 1`);
      if (!hit.length) return null;
      const target = facts(toWorkoutRow(hit[0]!));
      if (Math.abs(target.s - startHint) > DAY) return null;
      const near = await rows(c, `${SELECT_W('UTC')} WHERE k = 'w' AND e > ${target.s - AROUND} AND s < ${target.e + AROUND} AND id <> ${lit(workoutId)}`);
      return { target, neighbours: near.map((r) => facts(toWorkoutRow(r))) };
    }, { memoryLimit: '256MB' });
  }

  /** The person's workouts of the year before `beforeMs` (titles and the KROK line), without Strava copies or typed entries. */
  async history(uid: string, beforeMs: number): Promise<PastWorkout[]> {
    const deps = this.queryDeps(uid);
    return withDuck(async (c, dir) => {
      // Every workout on record: lifetime totals, counts and "yet" need all of them (summaries only, no streams).
      await loadType(c, dir, deps, WORKOUT_TYPE, [HISTORY_START, beforeMs], 'w', { what: 'raw', budget: { bytes: 0 } });
      const found = await rows(c, `${SELECT_W('UTC')} WHERE k = 'w' AND e <= ${beforeMs} AND s > ${HISTORY_START}`);
      return found.map((r) => facts(toWorkoutRow(r)))
        .filter((w) => { const c = classifySource(w.bid, w.metadata); return c !== 'stravaOrigin' && c !== 'manualEntry'; })
        .map((w) => ({ s: w.s, e: w.e, actName: w.actName, indoor: truthy(w.metadata.HKIndoorWorkout), distM: w.distM ?? null }));
    }, { memoryLimit: '256MB' });
  }
}
