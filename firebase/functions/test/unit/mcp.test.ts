import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { generateToken, hashToken, type TokenRecord } from '../../src/auth/tokens.js';
import { handleMcp, PLAN_TOOL_NAMES, TOOL_NAMES, type McpDeps } from '../../src/mcp/server.js';
import { MemoryPlanStore } from '../helpers/finalsurge.js';
import { makeEnv, upload, type Env } from '../helpers/memory.js';

class MemAuth {
  tokens = new Map<string, TokenRecord>();
  hits = new Map<string, number>();
  log: { tool: string; ok: boolean; provider: string; error?: string }[] = [];
  touched: string[] = [];
  limit = Infinity;
  async resolve(h: string) { return this.tokens.get(h) ?? null; }
  async hit(key: string) { const n = (this.hits.get(key) ?? 0) + 1; this.hits.set(key, n); return n <= this.limit; }
  async record(e: { tool: string; ok: boolean; provider: string; error?: string }) { this.log.push(e); }
  async touch(uid: string, provider: string) { this.touched.push(`${uid}:${provider}`); }
}

let env: Env;
let auth: MemAuth;
let server: Server;
let base: string;
let token: string;
let planTools = false;

beforeAll(async () => {
  env = makeEnv(Date.now());
  auth = new MemAuth();
  token = generateToken();
  auth.tokens.set(hashToken(token), { uid: env.uid, provider: 'claude', createdAt: 0 });
  const today = Date.now();
  await upload(env, { type: 'HKWorkoutTypeIdentifier', mode: 'recent', window: { start: today - 5 * 86_400_000, end: today } }, [
    { k: 'w', id: 'aaaaaaaa-0000-4000-8000-000000000001', s: today - 3_600_000, e: today - 1_800_000, act: 37, actName: 'Running', dur: 1800, en: 250, dist: 5000, src: 'Watch' },
  ]);
  const deps: McpDeps = { tokens: auth, limiter: auth, accessLog: auth, connections: auth, meta: env.meta, data: env.data,
    plans: new MemoryPlanStore(), planToolsFor: (uid) => planTools && uid === env.uid };
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    await handleMcp(Object.assign(req, { body }), res, deps);
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

async function connect(url: string) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

describe('MCP endpoint', () => {
  it('lists the training-plan tools for everyone but lets only accounts with the feature use them', async () => {
    const client = await connect(`${base}/mcp/${token}`);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(expect.arrayContaining(PLAN_TOOL_NAMES));
    expect(client.getInstructions()).toMatch(/training-plan services the user connected/);
    expect(client.getInstructions()).not.toMatch(/currently Final Surge/);
    const call = () => client.callTool({ name: 'get_planned_workouts', arguments: { start_date: '2026-12-01', end_date: '2026-12-07' } });
    expect(JSON.stringify((await call()).content)).toMatch(/not available in KROK for this account/);
    planTools = true;
    try { expect(JSON.stringify((await call()).content)).toMatch(/connect Final Surge/); } finally { planTools = false; }
    await client.close();
  });

  it('records why a call failed as a fixed code, and no code when it worked', async () => {
    const client = await connect(`${base}/mcp/${token}`);
    await client.callTool({ name: 'get_workout', arguments: { workout_id: 'aaaaaaaa-0000-4000-8000-00000000ffff' } });
    const failed = auth.log.at(-1)!;
    expect(failed).toMatchObject({ tool: 'get_workout', ok: false });
    expect(['not_found', 'bad_request', 'no_data']).toContain(failed.error);
    await client.callTool({ name: 'get_workouts', arguments: { start_date: '2026-01-01', end_date: '2026-01-07' } });
    expect(auth.log.at(-1)).toMatchObject({ tool: 'get_workouts', ok: true });
    expect(auth.log.at(-1)).not.toHaveProperty('error');
    await client.close();
  });

  it('lists tools and serves instructions', async () => {
    const client = await connect(`${base}/mcp/${token}`);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(tools.tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    expect(client.getInstructions()).toMatch(/read-only access/);
    expect(client.getInstructions()).not.toMatch(/get_glucose|get_health_events/);
    for (const name of ['get_glucose', 'get_health_events']) {
      expect(tools.tools.some((tool) => tool.name === name)).toBe(false);
      const result = await client.callTool({ name, arguments: { start_date: '2024-01-01', end_date: '2024-01-07' } });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.stringContaining('not found') })]));
    }
    expect(TOOL_NAMES).toEqual(expect.arrayContaining(['get_workouts', 'get_workout', 'get_workout_series', 'get_workout_route', 'workout_hr_zones', 'workout_splits', 'workout_hr_drift', 'workout_best_efforts', 'workout_elevation', 'get_daily_context']));
    await client.close();
  });

  it('runs a tool end to end and logs access without values', async () => {
    const client = await connect(`${base}/mcp/${token}`);
    const day = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const res = await client.callTool({ name: 'get_workouts', arguments: { start_date: yesterday, end_date: day, timezone: 'UTC' } });
    const body = JSON.parse((res.content as { text: string }[])[0]!.text);
    expect(body.workouts[0]).toMatchObject({ activity: 'Running', distance_km: 5, raw_data: 'none' });
    expect(auth.log.at(-1)).toMatchObject({ uid: env.uid, provider: 'claude', tool: 'get_workouts', ok: true });
    expect((auth.log.at(-1) as { ms?: number }).ms).toEqual(expect.any(Number));
    expect(auth.touched).toContain(`${env.uid}:claude`);
    await client.close();
  });

  it('returns tool errors as isError with a helpful message', async () => {
    const client = await connect(`${base}/mcp/${token}`);
    const res = await client.callTool({ name: 'get_workout', arguments: { workout_id: 'bbbbbbbb-0000-4000-8000-000000000002' } });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]!.text).toMatch(/get_workouts/);
    await client.close();
  });

  it('rejects unknown, malformed and revoked links', async () => {
    const post = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
    expect((await post('/mcp/short')).status).toBe(404);
    expect((await post(`/mcp/${generateToken()}`)).status).toBe(404);
    expect((await post('/mcp/')).status).toBe(404);
    const r = await fetch(`${base}/mcp/${token}`);
    expect(r.status).toBe(405);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('rate limits per link', async () => {
    auth.limit = 0;
    const r = await fetch(`${base}/mcp/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(429);
    auth.limit = Infinity;
  });

  it('stops working for users being deleted', async () => {
    env.meta.users.get(env.uid)!.deleting = true;
    const r = await fetch(`${base}/mcp/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(404);
    env.meta.users.get(env.uid)!.deleting = false;
  });
});
