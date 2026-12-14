// The questions Home suggests (shared/try-asking.json) must be answerable: every tool call a question relies on runs on
// the synthetic dataset through the real MCP endpoint, and the ones the dataset has data for must find it.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLAN_TOOL_NAMES, TOOL_NAMES } from '../../src/mcp/server.js';
import type { PlannedWorkoutDoc } from '../../src/finalsurge/store.js';
import { MemoryPlanStore } from '../helpers/finalsurge.js';
import { startSynthetic } from '../helpers/synthetic.js';
// @ts-expect-error plain JS module shared with the monitoring scripts
import { reviewerPlan } from '../../../../scripts/synthetic/reviewer-plan.mjs';

type Check = { tool: string; args: Record<string, unknown> };
type Question = { id: string; text: string; needs?: string[]; needsAny?: string[]; checks: Check[] };
const lib = JSON.parse(readFileSync(new URL('../../../../shared/try-asking.json', import.meta.url), 'utf8')) as {
  moments: { recentWorkout: { id: string; checks: Check[]; run: string; ride: string; swim: string; other: string } };
  questions: Question[];
};
const NEEDS = new Set(['workouts', 'runs', 'rides', 'swims', 'gps', 'sleep', 'hrv', 'plan', 'race']);
/** What the synthetic user has: Monday runs with GPS, sleep and HRV, plus the sample plan. Questions needing only these must find data. */
const SYNTHETIC_HAS = new Set(['workouts', 'runs', 'gps', 'sleep', 'hrv']);
const TODAY = '2024-12-31';
/** Inside the review account's sample plan week (1-7 Jan 2024), so the plan questions find planned workouts. */
const PLAN_TODAY = '2024-01-03';
const LAST_RUN = 'run-2024-12-30';

function fill(v: unknown, today: string): unknown {
  if (Array.isArray(v)) return v.map((x) => fill(x, today));
  if (typeof v !== 'string') return v;
  return v.replace('{lastWorkout}', LAST_RUN).replace(/\{today([+-]\d+)?\}/, (_, d: string | undefined) => {
    const t = new Date(`${today}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() + Number(d ?? 0));
    return t.toISOString().slice(0, 10);
  });
}

const all: Question[] = [...lib.questions, { ...lib.moments.recentWorkout, text: lib.moments.recentWorkout.run, needs: ['workouts'] }];

describe('try asking library', () => {
  it('has unique ids, text and valid needs, and only uses tools KROK has', () => {
    const ids = all.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tools = new Set<string>([...TOOL_NAMES, ...PLAN_TOOL_NAMES]);
    for (const q of all) {
      expect(q.id).toMatch(/^[a-z][a-z0-9_]{1,30}$/);
      expect(q.text.length).toBeGreaterThan(10);
      expect(q.text.length).toBeLessThanOrEqual(90);
      for (const n of [...(q.needs ?? []), ...(q.needsAny ?? [])]) expect(NEEDS.has(n), `${q.id}: ${n}`).toBe(true);
      expect(q.checks.length).toBeGreaterThan(0);
      for (const c of q.checks) expect(tools.has(c.tool), `${q.id}: ${c.tool}`).toBe(true);
    }
    expect(all.some((q) => !q.needs?.length && !q.needsAny?.length), 'one question everyone can ask').toBe(true);
  });

  describe('on the synthetic dataset', () => {
    let s: Awaited<ReturnType<typeof startSynthetic>>;
    beforeAll(async () => {
      // The synthetic user with the review account's sample plan connected, so the plan questions are checked too.
      const plans = new MemoryPlanStore();
      s = await startSynthetic({ plans, planToolsFor: () => true });
      const sample = reviewerPlan() as { connection: Record<string, unknown>; plans: PlannedWorkoutDoc[] };
      plans.addUser(s.env.uid);
      plans.conns.set(s.env.uid, sample.connection as never);
      plans.plans.set(s.env.uid, new Map(sample.plans.map((p) => [p.key, p])));
    }, 60_000);
    afterAll(async () => { await s.close(); });

    it.each(all.map((q) => [q.id, q] as const))('%s is answerable', async (_id, q) => {
      const plan = q.needs?.includes('plan') ?? false;
      const hasData = plan || [...(q.needs ?? [])].every((n) => SYNTHETIC_HAS.has(n));
      for (const c of q.checks) {
        const args = Object.fromEntries(Object.entries(c.args).map(([k, v]) => [k, fill(v, plan ? PLAN_TODAY : TODAY)]));
        const r = await s.call(c.tool, args);
        expect(r.isError, `${q.id} ${c.tool}: ${r.text.slice(0, 200)}`).toBe(false);
        if (!hasData) continue;
        if (c.tool === 'get_planned_workouts') expect(r.json?.count, `${q.id}: no planned workouts`).toBeGreaterThan(0);
        else if (c.tool === 'compare_plan_to_actual') {
          expect((r.json?.days as { match?: string }[] | undefined)?.some((d) => d.match === 'matched'), `${q.id}: nothing to compare`).toBe(true);
        } else expect(r.json?.dataAsOf, `${q.id} ${c.tool} found no data`).toBeTruthy();
      }
    }, 30_000);
  });
});
