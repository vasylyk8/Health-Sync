import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { PlanStep, PlannedWorkout } from '../../src/finalsurge/plan.js';
import type { PlannedWorkoutDoc } from '../../src/finalsurge/store.js';
import { generateToken, hashToken, type TokenRecord } from '../../src/auth/tokens.js';
import { handleMcp, TOOL_NAMES, WATCH_TOOL_NAMES, toolScopes, type McpDeps } from '../../src/mcp/server.js';
import type { QueryDeps } from '../../src/query/context.js';
import { paceToSpeed, toWatchSpec, watchUuid, WatchMapError } from '../../src/watch/map.js';
import { createWatchWorkout, itemId, phoneQueue, phoneReport, removeFromWatch, sendToWatch, watchStatus, type WatchDeps, type WatchItem, type WatchStore } from '../../src/watch/queue.js';
import { MemoryPlanStore } from '../helpers/finalsurge.js';
import { makeEnv } from '../helpers/memory.js';

process.env.HS_LOG = 'off';
const NOW = Date.UTC(2026, 11, 16, 12);
const DAY = 86_400_000;

const time = (seconds: number, extra: Partial<PlanStep> = {}): PlanStep => ({ kind: 'step', intensity: null, name: null, duration: { type: 'time', text: '', seconds }, targets: [], note: null, ...extra });
const dist = (meters: number, extra: Partial<PlanStep> = {}): PlanStep => ({ kind: 'step', intensity: null, name: null, duration: { type: 'distance', value: meters, unit: 'm', meters }, targets: [], note: null, ...extra });
const hr = (low: number, high: number) => ({ type: 'heart_rate', low, high, unit: 'bpm', zone: null });

function plan(o: Partial<PlannedWorkout> = {}): PlannedWorkout {
  return {
    source: 'final_surge', id: 'P1', date: '2026-12-17', time: null, title: 'Track 5x1k', sport: 'Run', sub_type: null, is_rest_day: false, is_race: false,
    coach_assigned: true, status: 'Planned', coach_notes: null, planned_distance: null, planned_duration_s: null, workout_target: null, notes_hr_target: null,
    steps: [
      time(600, { intensity: 'warmup' }),
      { kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 5, steps: [
        dist(1000, { intensity: 'active', targets: [hr(175, 165)] }),
        time(120, { intensity: 'rest' }),
      ] },
      { kind: 'step', intensity: 'cooldown', name: null, duration: { type: 'open' }, targets: [], note: null },
    ],
    first_seen_at: new Date(NOW).toISOString(), edits_since_first_seen: 0, ...o,
  };
}

describe('planned workout to Watch workout', () => {
  it('keeps warm-up, repeats with their targets, recoveries and cool-down exactly as planned', () => {
    const { spec, leftOut, stepCount } = toWatchSpec(plan());
    expect(spec).toEqual({
      version: 1, displayName: 'Track 5x1k', activity: 'running', location: 'outdoor', date: '2026-12-17', hour: 6, minute: 0,
      warmup: { goal: { type: 'time', seconds: 600 } },
      blocks: [{ iterations: 5, steps: [
        { purpose: 'work', goal: { type: 'distance', meters: 1000 }, alert: { type: 'heart_rate', low: 165, high: 175 } },
        { purpose: 'recovery', goal: { type: 'time', seconds: 120 } },
      ] }],
      cooldown: { goal: { type: 'open' } },
    });
    expect(leftOut).toEqual([]);
    expect(stepCount).toBe(4);
  });

  it('turns pace ranges into speed and uses the plan time', () => {
    const p = plan({ time: '07:30', steps: [dist(400, { targets: [{ type: 'pace', low: '4:00', high: '4:10', unit: 'min/km', zone: null }] })] });
    const { spec } = toWatchSpec(p);
    expect(spec).toMatchObject({ hour: 7, minute: 30, blocks: [{ iterations: 1, steps: [{ alert: { type: 'speed', low: 4, high: 4.167 } }] }] });
    expect(paceToSpeed('8:00', 'min/mi')).toBeCloseTo(3.353, 3);
    expect(paceToSpeed('fast', 'min/km')).toBeNull();
  });

  it('names targets the Watch cannot hold instead of converting them', () => {
    const p = plan({ steps: [
      time(1200, { targets: [{ type: 'heart_rate_zone', low: 3, high: 3, unit: null, zone: 3 }, { type: 'heart_rate', low: 140, high: 152, unit: 'bpm', zone: null, resolved_by: 'Intervals.icu', resolved_from: '3 hr_zone' }] }),
      time(600, { targets: [{ type: 'power_relative', low: 50, high: 60, unit: '%ftp', zone: null }] }),
      time(300, { targets: [hr(120, 130), { type: 'power', low: 200, high: 220, unit: 'W', zone: null }] }),
      time(300, { ramp: true, targets: [hr(120, 150)] }),
    ] });
    const { spec, leftOut } = toWatchSpec(p);
    expect(spec.blocks[0]!.steps.map((s) => s.alert?.type ?? null)).toEqual(['heart_rate', null, 'heart_rate', null]);
    // The coach's zone that Intervals.icu itself resolved into the range now on the Watch is not reported as missing.
    expect(leftOut).toEqual([
      'Step 2: power relative 50-60 %ftp (the Watch alerts on absolute ranges only)',
      'Step 3: power 200-220 W (the Watch alerts on one target per step)',
      'Step 4: heart rate 120-150 bpm (a ramp: the target changes across the step)',
    ]);
  });

  it('writes out a repeat inside a repeat', () => {
    const inner: PlanStep = { kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 2, steps: [dist(200), time(60, { intensity: 'rest' })] };
    const { spec } = toWatchSpec(plan({ steps: [{ kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 3, steps: [inner, time(180, { intensity: 'recovery' })] }] }));
    expect(spec.blocks).toHaveLength(1);
    expect(spec.blocks[0]!.iterations).toBe(3);
    expect(spec.blocks[0]!.steps.map((s) => s.purpose)).toEqual(['work', 'recovery', 'work', 'recovery', 'recovery']);
  });

  it('sends a plan without steps as one step with the coach\'s total', () => {
    expect(toWatchSpec(plan({ steps: [], planned_distance: { value: 10, unit: 'km', meters: 10_000 }, planned_duration_s: 3600 })).spec.blocks)
      .toEqual([{ iterations: 1, steps: [{ purpose: 'work', goal: { type: 'distance', meters: 10_000 } }] }]);
    expect(toWatchSpec(plan({ steps: [], sport: 'Ride', sub_type: 'VirtualRide' })).spec).toMatchObject({ activity: 'cycling', location: 'indoor', blocks: [{ steps: [{ goal: { type: 'open' } }] }] });
  });

  it('refuses rest days, other sports and steps it cannot hold', () => {
    const code = (p: PlannedWorkout) => { try { toWatchSpec(p); return null; } catch (e) { return (e as WatchMapError).code; } };
    expect(code(plan({ is_rest_day: true }))).toBe('rest_day');
    expect(code(plan({ sport: 'Swim' }))).toBe('unsupported_sport');
    expect(code(plan({ sport: 'Strength' }))).toBe('unsupported_sport');
    expect(code(plan({ steps: [{ kind: 'step', intensity: null, name: null, duration: { type: 'calories', text: '500' }, targets: [], note: null }] }))).toBe('unsupported_step');
    expect(code(plan({ steps: [time(30_000, { suspect_duration: true })] }))).toBe('unsupported_step');
    const many: PlanStep = { kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 40, steps: [dist(100), dist(100)] };
    expect(code(plan({ steps: [{ kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 2, steps: [many] }] }))).toBe('too_long');
  });

  it('names a left-out target once even inside repeats, and keeps a warm-up-only plan without empty blocks', () => {
    const inner: PlanStep = { kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 3, steps: [time(60, { targets: [{ type: 'heart_rate_zone', low: 4, high: 4, unit: null, zone: 4 }] })] };
    const { leftOut } = toWatchSpec(plan({ steps: [{ kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 2, steps: [inner] }] }));
    expect(leftOut).toHaveLength(1);
    expect(toWatchSpec(plan({ steps: [time(600, { intensity: 'warmup' }), time(300, { intensity: 'cooldown' })] })).spec.blocks).toEqual([]);
    expect(toWatchSpec(plan({ steps: [], planned_distance: { value: 10, unit: 'km', meters: 10_000 }, planned_duration_s: 3600 })).leftOut).toEqual([expect.stringMatching(/Planned duration 60 min/)]);
    const zero: PlanStep = { kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 0, steps: [dist(400)] };
    expect(() => toWatchSpec(plan({ steps: [zero] }))).toThrow(WatchMapError);
  });

  it('gives the same Watch id for the same plan and account only', () => {
    expect(watchUuid('u1', 'P1')).toBe(watchUuid('u1', 'P1'));
    expect(watchUuid('u1', 'P1')).not.toBe(watchUuid('u2', 'P1'));
    expect(watchUuid('u1', 'P1')).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
  });
});

class MemoryWatchStore implements WatchStore {
  items = new Map<string, WatchItem>();
  async get(_uid: string, id: string) { const i = this.items.get(id); return i ? structuredClone(i) : null; }
  async put(_uid: string, item: WatchItem) { this.items.set(item.id, structuredClone(item)); }
  async report(_uid: string, id: string, hash: string, decide: (i: WatchItem) => Partial<WatchItem> | 'delete' | null) {
    const i = this.items.get(id);
    if (!i || i.specHash !== hash) return false;
    const p = decide(i);
    if (p === null) return false;
    if (p === 'delete') this.items.delete(id); else Object.assign(i, p);
    return true;
  }
  async list() { return [...this.items.values()].map((i) => structuredClone(i)); }
  async delete(_uid: string, ids: string[]) { ids.forEach((id) => this.items.delete(id)); }
}

/** A Final Surge plan document for the given day with a simple structured run. */
function fsDoc(key: string, date: string, hrLow = '150'): PlannedWorkoutDoc {
  const row = { key, workout_date: `${date}T00:00:00`, workout_time: null, name: 'Tempo', description: null, workout_status_text: 'Planned', coach_assigned: true, is_race: false,
    Activities: [{ activity_type_name: 'Run', activity_sub_type_name: null, planned_amount: null, planned_amount_type: null, planned_duration: null }] };
  const steps = { target_options: [{ name: 'Tempo', target: 'hr', steps: [
    { type: 'step', intensity: 'ACTIVE', durationType: 'TIME', duration: '20:00', target: [{ targetType: 'hr', targetLow: hrLow, targetHigh: '160', zoneBased: false }], comments: null },
  ] }] };
  return { key, date, listHash: key, rowJson: JSON.stringify(row), stepsJson: JSON.stringify(steps), firstSeenAt: NOW - DAY, updatedAt: NOW, history: [] };
}

function setup() {
  const env = makeEnv(NOW);
  const plans = new MemoryPlanStore();
  plans.addUser(env.uid);
  plans.conns.set(env.uid, { provider: 'finalsurge', connVersion: 1, login: 'x', session: null, status: 'ok', errorCode: null, shareWithAI: true, connectedAt: NOW - 30 * DAY,
    lastSyncAt: NOW - 3_600_000, lastAttemptAt: NOW - 3_600_000, initialDone: true, notBefore: 0, failures: 0, leaseUntil: 0, planned: 2 });
  plans.plans.set(env.uid, new Map([['T1', fsDoc('T1', '2026-12-17')], ['OLD', fsDoc('OLD', '2026-12-10')], ['FAR', fsDoc('FAR', '2027-01-20')]]));
  const store = new MemoryWatchStore();
  const woken: string[] = [];
  const w: WatchDeps = { store, wake: async (uid) => { woken.push(uid); } };
  const q: QueryDeps = { uid: env.uid, meta: env.meta, data: env.data, now: () => NOW, tz: 'Europe/Berlin', plans, planOffered: true };
  return { env, plans, store, w, q, woken };
}

describe('Watch queue', () => {
  it('queues a planned workout once, wakes the phone and reports progress honestly', async () => {
    const { q, w, store, woken, env } = setup();
    const r = await sendToWatch(q, w, { plan_id: 'T1' });
    expect(r).toMatchObject({ status: 'waiting_for_phone', plan: { id: 'T1', source: 'Final Surge', date: '2026-12-17' }, on_watch: { activity: 'running', scheduled_for: '2026-12-17 06:00', steps: 1 }, left_out: [] });
    expect(woken).toEqual([env.uid]);
    expect(store.items.size).toBe(1);
    // Asking again reports the same item without queueing or waking twice.
    expect(await sendToWatch(q, w, { plan_id: 'T1' })).toMatchObject({ status: 'waiting_for_phone' });
    expect(woken).toHaveLength(1);
    expect(await watchStatus(w, env.uid, true)).toEqual({ offered: true, pending: 1 });

    const { items } = await phoneQueue(w, env.uid, true, 'Europe/Berlin', NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: itemId('T1'), action: 'schedule', uuid: watchUuid(env.uid, 'T1'), spec: { displayName: 'Tempo', blocks: [{ steps: [{ alert: { type: 'heart_rate', low: 150, high: 160 } }] }] } });
    expect(await phoneReport(w, env.uid, { results: [{ id: items[0]!.id, hash: items[0]!.hash, outcome: 'scheduled' }] }, NOW)).toEqual({ saved: 1 });
    expect(await sendToWatch(q, w, { plan_id: 'T1' })).toMatchObject({ status: 'on_watch' });
    expect((await phoneQueue(w, env.uid, true, 'Europe/Berlin', NOW)).items).toEqual([]);
  });

  it('replaces the Watch entry when the coach changed the plan, and ignores a stale report', async () => {
    const { q, w, plans, env } = setup();
    await sendToWatch(q, w, { plan_id: 'T1' });
    const first = (await phoneQueue(w, env.uid, true, 'UTC', NOW)).items[0]!;
    await phoneReport(w, env.uid, { results: [{ id: first.id, hash: first.hash, outcome: 'scheduled' }] }, NOW);
    plans.plans.get(env.uid)!.set('T1', fsDoc('T1', '2026-12-17', '155'));
    const r = await sendToWatch(q, w, { plan_id: 'T1' });
    expect(r).toMatchObject({ status: 'waiting_for_phone', notes: expect.arrayContaining([expect.stringMatching(/replaces the one on the Watch/)]) });
    const second = (await phoneQueue(w, env.uid, true, 'UTC', NOW)).items[0]!;
    expect(second.uuid).toBe(first.uuid);
    expect(second.hash).not.toBe(first.hash);
    // A late report for the old version changes nothing.
    expect(await phoneReport(w, env.uid, { results: [{ id: first.id, hash: first.hash, outcome: 'failed', code: 'error' }] }, NOW)).toEqual({ saved: 0 });
  });

  it('refuses past, far-off, unknown and unavailable plans', async () => {
    const { q, w } = setup();
    await expect(sendToWatch(q, w, { plan_id: 'OLD' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(sendToWatch(q, w, { plan_id: 'FAR' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(sendToWatch(q, w, { plan_id: 'nope' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(sendToWatch({ ...q, planOffered: false }, w, { plan_id: 'T1' })).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('takes a workout off the Watch through the phone, and a removal asked mid-scheduling wins', async () => {
    const { q, w, store, env } = setup();
    await sendToWatch(q, w, { plan_id: 'T1' });
    const item = (await phoneQueue(w, env.uid, true, 'UTC', NOW)).items[0]!;
    expect(await removeFromWatch(q, w, { plan_id: 'T1' })).toMatchObject({ status: 'waiting_for_phone' });
    // The phone finishes the earlier scheduling after the removal was asked: the removal stays pending.
    expect(await phoneReport(w, env.uid, { results: [{ id: item.id, hash: item.hash, outcome: 'scheduled' }] }, NOW)).toEqual({ saved: 0 });
    const next = (await phoneQueue(w, env.uid, true, 'UTC', NOW)).items;
    expect(next).toEqual([{ id: item.id, action: 'remove', uuid: item.uuid, hash: item.hash }]);
    expect(await phoneReport(w, env.uid, { results: [{ id: item.id, hash: item.hash, outcome: 'removed' }] }, NOW)).toEqual({ saved: 1 });
    expect(store.items.size).toBe(0);
    await expect(removeFromWatch(q, w, { plan_id: 'T1' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps asking for permission and explains a refusal', async () => {
    const { q, w, env } = setup();
    await sendToWatch(q, w, { plan_id: 'T1' });
    const item = (await phoneQueue(w, env.uid, true, 'UTC', NOW)).items[0]!;
    await phoneReport(w, env.uid, { results: [{ id: item.id, hash: item.hash, outcome: 'failed', code: 'needs_permission' }] }, NOW);
    expect(await sendToWatch(q, w, { plan_id: 'T1' })).toMatchObject({ status: 'waiting_for_permission', message: expect.stringMatching(/open KROK and tap Allow/) });
    expect((await phoneQueue(w, env.uid, true, 'UTC', NOW)).items).toHaveLength(1);
    await phoneReport(w, env.uid, { results: [{ id: item.id, hash: item.hash, outcome: 'failed', code: 'permission_denied' }] }, NOW);
    expect((await phoneQueue(w, env.uid, true, 'UTC', NOW)).items).toHaveLength(0);
    // Asking again after a failure tries again.
    expect(await sendToWatch(q, w, { plan_id: 'T1' })).toMatchObject({ status: 'waiting_for_phone' });
  });

  it('accepts only fixed phone reports and forgets entries well in the past', async () => {
    const { w, store, env } = setup();
    await expect(phoneReport(w, env.uid, { results: [{ id: 'x', hash: 'y', outcome: 'scheduled' }] })).rejects.toThrow(/id and hash/);
    await expect(phoneReport(w, env.uid, { results: [{ id: 'a'.repeat(32), hash: 'b'.repeat(32), outcome: 'failed', code: 'my HR is 150' }] })).rejects.toThrow(/code/);
    await store.put(env.uid, { id: 'c'.repeat(32), planId: 'X', source: 'final_surge', date: '2026-11-01', uuid: 'U', specJson: '{}', specHash: 'd'.repeat(32), status: 'scheduled', code: null, requestedAt: 0, updatedAt: 0 });
    await phoneQueue(w, env.uid, true, 'UTC', NOW);
    expect(store.items.size).toBe(0);
    expect(await phoneQueue(w, env.uid, false, 'UTC', NOW)).toEqual({ offered: false, items: [] });
  });
});

describe('Watch tools on the MCP server', () => {
  class MemAuth {
    tokens = new Map<string, TokenRecord>();
    async resolve(h: string) { return this.tokens.get(h) ?? null; }
    async hit() { return true; }
    async record() {}
    async touch() {}
  }
  let server: Server;
  let base: string;
  let token: string;
  let on = false;
  const s = setup();
  beforeAll(async () => {
    const auth = new MemAuth();
    token = generateToken();
    auth.tokens.set(hashToken(token), { uid: s.env.uid, provider: 'claude', createdAt: 0 });
    const deps: McpDeps = { tokens: auth, limiter: auth, accessLog: auth, connections: auth, meta: s.env.meta, data: s.env.data, now: () => NOW,
      plans: s.plans, planToolsFor: () => true, watch: s.w, watchFor: () => on };
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      await handleMcp(Object.assign(req, { body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined }), res, deps);
    });
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => server.close());

  it('lists the Watch tools only for accounts with the feature, marked as not read-only', async () => {
    const connect = async () => { const c = new Client({ name: 't', version: '1' }); await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${token}`))); return c; };
    let c = await connect();
    expect((await c.listTools()).tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(c.getInstructions()).not.toMatch(/send_workout_to_watch/);
    await c.close();
    on = true;
    c = await connect();
    const tools = (await c.listTools()).tools;
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(WATCH_TOOL_NAMES));
    expect(tools.find((t) => t.name === 'send_workout_to_watch')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.find((t) => t.name === 'remove_workout_from_watch')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === 'get_workouts')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(c.getInstructions()).toMatch(/send_workout_to_watch/);
    const r = await c.callTool({ name: 'send_workout_to_watch', arguments: { plan_id: 'T1' } });
    expect(r.structuredContent).toMatchObject({ status: 'waiting_for_phone' });
    await c.close();
    on = false;
    expect(WATCH_TOOL_NAMES.every((n) => toolScopes(n).length > 0)).toBe(true);
  });
});

describe('Watch workout contract with the iPhone', () => {
  // The phone decodes these exact shapes into WorkoutKit workouts (ios/HealthSyncTests/WatchScheduleTests.swift).
  const FIXTURES = join(import.meta.dirname, '../../../../shared/watch-spec-fixtures.json');
  const cases = () => [
    plan(),
    plan({ time: '07:30', sport: 'Ride', sub_type: 'VirtualRide', title: 'Sweet spot', steps: [
      time(600, { intensity: 'warmup', targets: [{ type: 'power', low: 120, high: 150, unit: 'W', zone: null }] }),
      { kind: 'repeat', intensity: null, name: null, duration: { type: 'open' }, targets: [], note: null, repeats: 3, steps: [
        time(480, { targets: [{ type: 'power', low: 230, high: 245, unit: 'W', zone: null }, { type: 'cadence', low: 85, high: 95, unit: 'rpm', zone: null }] }),
        time(240, { intensity: 'rest', targets: [{ type: 'cadence', low: 80, high: 90, unit: 'rpm', zone: null }] }),
      ] },
    ] }),
    plan({ title: 'Progression', steps: [dist(5000, { targets: [{ type: 'pace', low: '4:50', high: '5:10', unit: 'min/km', zone: null }] }), dist(2000)] }),
    plan({ title: 'Long walk', sport: 'Walk', steps: [], planned_duration_s: 5400 }),
  ].map((p) => toWatchSpec(p).spec);

  it('matches the shared fixtures the iPhone tests read', () => {
    if (process.env.UPDATE_FIXTURES) writeFileSync(FIXTURES, JSON.stringify(cases(), null, 2) + '\n');
    expect(JSON.parse(readFileSync(FIXTURES, 'utf8'))).toEqual(cases());
  });
});


describe('create_watch_workout (a workout the AI designed)', () => {
  const good = () => ({
    confirmed: true, name: 'Threshold 4x6', sport: 'running', date: '2026-12-17', time: '07:30',
    warmup: { goal: { type: 'time', seconds: 600 } },
    blocks: [{ iterations: 4, steps: [
      { purpose: 'work', goal: { type: 'time', seconds: 360 }, alert: { type: 'pace', fast_sec_per_km: 270, slow_sec_per_km: 285 } },
      { purpose: 'recovery', goal: { type: 'time', seconds: 120 } },
    ] }],
    cooldown: { goal: { type: 'open' } },
  });

  it('queues the workout with the pace turned into a speed range, then reports honestly and is idempotent', async () => {
    const { q, w, store, woken } = setup();
    const r = await createWatchWorkout(q, w, good());
    expect(r).toMatchObject({ status: 'waiting_for_phone', on_watch: { name: 'Threshold 4x6', activity: 'running', scheduled_for: '2026-12-17 07:30', steps: 4 } });
    const items = await store.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ source: 'assistant', status: 'queued', date: '2026-12-17' });
    const spec = JSON.parse(items[0]!.specJson);
    const alert = spec.blocks[0].steps[0].alert;
    expect(alert.type).toBe('speed');
    expect(alert.low).toBeCloseTo(1000 / 285, 6);
    expect(alert.high).toBeCloseTo(1000 / 270, 6);
    expect(woken).toHaveLength(1);
    // The same workout again is the same entry.
    await createWatchWorkout(q, w, good());
    expect(await store.list()).toHaveLength(1);
    expect(woken).toHaveLength(1);
    // A changed workout is a new one; `replaces` takes the old one off in the same call.
    const first = (r as { workout_id: string }).workout_id;
    const second = await createWatchWorkout(q, w, { ...good(), name: 'Threshold 5x6', replaces: first }) as unknown as { workout_id: string; notes: string[] };
    const all = await store.list();
    expect(all).toHaveLength(2);
    expect(all.find((i) => i.planId === first)?.status).toBe('remove_requested');
    expect(all.find((i) => i.planId === second.workout_id)?.status).toBe('queued');
    expect(second.notes.join(' ')).toContain('replaces');
    expect(await removeFromWatch(q, w, { plan_id: second.workout_id })).toMatchObject({ status: 'waiting_for_phone' });
  });

  it('caps how many workouts can wait at once', async () => {
    const { q, w, store } = setup();
    for (let i = 0; i < 30; i++) await createWatchWorkout(q, w, { ...good(), name: `W${i}` });
    expect(await store.list()).toHaveLength(30);
    await expect(createWatchWorkout(q, w, { ...good(), name: 'one too many' })).rejects.toMatchObject({ code: 'bad_request' });
    // Taking one off frees a place.
    const [any] = await store.list();
    await removeFromWatch(q, w, { plan_id: any!.planId });
    await expect(createWatchWorkout(q, w, { ...good(), name: 'one too many' })).resolves.toMatchObject({ status: 'waiting_for_phone' });
  });

  it('says so when its time today has already passed', async () => {
    const { q, w } = setup();
    const r = await createWatchWorkout(q, w, { ...good(), date: '2026-12-16', time: '08:00' }) as unknown as { notes: string[] };
    expect(r.notes.join(' ')).toContain('already passed');
  });

  it('defaults to 06:00 and outdoor, and mentions it', async () => {
    const { q, w } = setup();
    const noTime: Record<string, unknown> = good();
    delete noTime.time;
    const r = await createWatchWorkout(q, w, noTime) as unknown as { on_watch: { scheduled_for: string; location: string }; notes: string[] };
    expect(r.on_watch).toMatchObject({ scheduled_for: '2026-12-17 06:00', location: 'outdoor' });
    expect(r.notes.join(' ')).toContain('06:00');
  });

  it('refuses anything unconfirmed, malformed, out of range or past', async () => {
    const { q, w, store } = setup();
    const bad = async (patch: Record<string, unknown>) => expect(createWatchWorkout(q, w, { ...good(), ...patch })).rejects.toMatchObject({ code: 'bad_request' });
    await bad({ confirmed: false });
    await bad({ sport: 'swimming' });
    await bad({ date: '2026-12-10' });
    await bad({ date: '2027-01-20' });
    await bad({ date: '2026-02-30' });
    await bad({ time: '25:00' });
    await bad({ name: '   ' });
    await bad({ extra: 'field' });
    await bad({ blocks: [{ iterations: 100, steps: [{ purpose: 'work', goal: { type: 'open' } }] }] });
    await bad({ blocks: [{ iterations: 1, steps: [{ purpose: 'work', goal: { type: 'time', seconds: 60 }, alert: { type: 'heart_rate', low: 170, high: 150 } }] }] });
    await bad({ blocks: [{ iterations: 1, steps: [{ purpose: 'work', goal: { type: 'time', seconds: 60 }, alert: { type: 'pace', fast_sec_per_km: 300, slow_sec_per_km: 280 } }] }] });
    await bad({ blocks: [{ iterations: 1, steps: [{ purpose: 'work', goal: { type: 'time', seconds: 1 } }] }] });
    const many = Array.from({ length: 4 }, () => ({ iterations: 1, steps: Array.from({ length: 20 }, () => ({ purpose: 'work', goal: { type: 'open' } })) }));
    await bad({ blocks: many });
    expect(await store.list()).toHaveLength(0);
  });

  it('keeps only plain text in the name', async () => {
    const { q, w, store } = setup();
    await createWatchWorkout(q, w, { ...good(), name: 'Easy\n\u0007  run\u2028to\u202eday\u200b' });
    expect(JSON.parse((await store.list())[0]!.specJson).displayName).toBe('Easy run to day');
  });
});
