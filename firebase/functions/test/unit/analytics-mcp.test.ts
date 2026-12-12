import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { generateToken, hashToken } from '../../src/auth/tokens.js';
import { handleAnalyticsMcp } from '../../src/analytics/mcp.js';
import type { DailyRollup } from '../../src/analytics/rollup.js';

const token = generateToken();
const today = '2026-09-01';
const row: DailyRollup = {
  date: today, generatedAt: Date.UTC(2026, 8, 1, 13),
  cohort: { steps: { first_opened: 10, health_connect_started: 8, health_connected: 7, apple_linked: 6, first_sync_ready: 6, assistant_connected: 5, activated: 4 }, byProvider: {}, byAppVersion: {} },
  usage: { activeUsers: 4, calls: 12, successfulCalls: 11, failedCalls: 1, byProvider: { claude: { activeUsers: 4, calls: 12 } } },
  reliability: { syncAttempts: 9, syncSuccesses: 8, syncFailures: 1, syncDurationCount: 9, syncDurationSumMs: 9000, syncDurationBuckets: [0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0], mcpDurationCount: 12, mcpDurationSumMs: 1200, mcpDurationBuckets: [12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], syncByAppVersion: { '1.0.0': { attempts: 5, successes: 4, durationCount: 5, durationSumMs: 5000, durationBuckets: [0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0] } } },
  retention: { activated: 4, w1Eligible: 2, w1Retained: 1, w4Eligible: 0, w4Retained: 0 },
};

const v2: DailyRollup = {
  ...row, date: '2026-10-01', version: 2,
  cohort: { ...row.cohort, byChannel: { appstore: { ...row.cohort.steps, first_opened: 3 }, testflight: { ...row.cohort.steps, first_opened: 7 } }, restored: 2 },
  people: { new: 1, active1d: 2, active7d: 3, active28d: 3, syncing7d: 3, deleted: 0, active28dByProvider: { claude: 2, chatgpt: 1 } },
  usage: { ...row.usage, questions: 4, questionsAnswered: 4, questionsWithIncompleteData: 1, completeCalls: 9, incompleteCalls: 2, internalCalls: 500 },
  records: { batches: 20, published: 18, rejected: 1, discarded: 1, sent: 1000, kept: 997, skipped: 3, lossByType: { HKQuantityTypeIdentifierStepCount: { batches: 1, skipped: 3 } }, rejectedReasons: { 'checksum mismatch': 1 }, phoneUploaded: 20, phoneReports: 4, accountsWithPending: 1 },
  stored: { asOf: Date.UTC(2026, 9, 1, 13), accounts: 3, people: 3, bytes: 1234, workoutRawBytes: 99, recordsReceived: 5000, types: 12, byType: { other: { accounts: 3, recordsReceived: 5000, bytes: 1234 } }, fullySynced: 2, catchingUp: 1, notSyncing7d: 0, nonPeopleWithData: 0, pastDeletionDate: 0, internalAccounts: 2 },
  checks: ['records_not_stored', 'batches_rejected'],
};
let current: DailyRollup[] = [row];

class FakeDb {
  collection(name: string) {
    if (name === 'analyticsTokens') return { doc: (id: string) => ({ get: async () => ({ exists: id === hashToken(token), get: () => undefined }) }) };
    if (name === 'analyticsRollups') {
      const chain = { where: () => chain, orderBy: () => chain, get: async () => ({ empty: false, docs: current.map((r) => ({ data: () => r })) }) };
      return chain;
    }
    throw new Error(`unexpected collection ${name}`);
  }
}

class Limiter { limit = true; async hit() { return this.limit; } }

let server: Server, base: string, limiter: Limiter, insights = false;

beforeAll(async () => {
  limiter = new Limiter();
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    await handleAnalyticsMcp(Object.assign(req, { body }), res, { db: new FakeDb() as never, limiter, insights });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());
afterEach(() => { current = [row]; insights = false; });

async function connect() {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/analytics-mcp/${token}`)));
  return client;
}

describe('KROK Analytics MCP', () => {
  it('is a separate aggregate-only read-only connector', async () => {
    const client = await connect();
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual(['activation_funnel', 'android_demand', 'cost_overview', 'cost_trend', 'data_integrity', 'feedback', 'metric_definition', 'reliability', 'retention', 'strava_overview', 'usage_overview', 'usage_patterns']);
    expect(tools.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(client.getInstructions()).toMatch(/aggregate product-usage/);
    expect(client.getInstructions()).toMatch(/never contains Apple Health values/);
    await client.close();
  });

  it('adds the opted-in tools only while insights are switched on', async () => {
    insights = true;
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['audience_overview', 'user_list', 'user_detail', 'usage_patterns', 'workout_areas']));
    expect(names).toHaveLength(16);
    const text = client.getInstructions() ?? '';
    expect(text).toMatch(/only people who said yes/);
    expect(text).not.toMatch(/never contains Apple Health values/);
    expect(text).toMatch(/never for marketing/);
    await client.close();
  });

  it('answers a usage question without identifiers or raw rows', async () => {
    const client = await connect();
    const res = await client.callTool({ name: 'usage_overview', arguments: { start_date: today, end_date: today } });
    expect(res.isError).not.toBe(true);
    const text = (res.content as { text: string }[])[0]!.text;
    const body = JSON.parse(text);
    expect(body).toMatchObject({ newly_activated_installs: 4, tool_calls: { successful: 11, failed: 1 }, installs: { total: 10 } });
    // A day computed before people-based counting is labelled as such.
    expect(body.data_notes.join(' ')).toMatch(/before the accuracy upgrade/);
    expect(text).not.toMatch(/uid|email|route|workout|u1/);
    await client.close();
  });

  it('counts installs that restored an existing account as past the Apple page, not as drop-offs', async () => {
    current = [v2];
    const client = await connect();
    const call = async (args: Record<string, string>) => JSON.parse(((await client.callTool({ name: 'activation_funnel', arguments: { start_date: v2.date, end_date: v2.date, ...args } })).content as { text: string }[])[0]!.text);
    const body = await call({});
    const names = body.steps.map((s: { name: string }) => s.name);
    expect(names.slice(2, 6)).toEqual(['health_connected', 'apple_linked', 'apple_page_passed', 'first_sync_ready']);
    const step = (b: { steps: { name: string; installs: number | null; rate_from_first_open: number | null }[] }, n: string) => b.steps.find((s) => s.name === n)!;
    // 6 linked their own account + 2 signed in and switched to the account their Apple ID already had.
    expect(step(body, 'apple_linked').installs).toBe(6);
    expect(step(body, 'apple_page_passed')).toEqual({ name: 'apple_page_passed', installs: 8, rate_from_first_open: 0.8 });
    expect(body.notes.join(' ')).toMatch(/apple_page_passed/);
    // Restores are not stored per app version, so the step is withheld rather than shown without them.
    const byVersion = await call({ app_version: '1.0.0' });
    expect(step(byVersion, 'apple_page_passed')).toEqual({ name: 'apple_page_passed', installs: null, rate_from_first_open: null });
    current = [row];
    await client.close();
  });

  it('counts people, not installs, and withholds small groups', async () => {
    current = [v2];
    const client = await connect();
    const res = await client.callTool({ name: 'usage_overview', arguments: { start_date: v2.date, end_date: v2.date } });
    const body = JSON.parse((res.content as { text: string }[])[0]!.text);
    expect(body.people).toMatchObject({ new_people: 1, active_last_7_days: 3, active_last_28_days: 3, active_last_28_days_by_provider: { claude: null, chatgpt: null } });
    expect(body.installs).toMatchObject({ total: 10, by_channel: { appstore: 3, testflight: 7 }, restored_existing_account: 2 });
    expect(body.questions).toMatchObject({ estimated: 4, with_incomplete_data: 1 });
    expect(body.tool_calls.complete_answer_rate).toBeCloseTo(9 / 11);
    expect(body.internal_calls_excluded).toBe(500);
    expect(body.data_notes.join(' ')).toMatch(/Small sample: 3 people/);
    current = [row];
    await client.close();
  });

  it('reports the record check, stored data and alerts', async () => {
    current = [row, v2];
    const client = await connect();
    const res = await client.callTool({ name: 'data_integrity', arguments: { start_date: row.date, end_date: v2.date } });
    const text = (res.content as { text: string }[])[0]!.text;
    const body = JSON.parse(text);
    expect(body.records_check).toMatchObject({ records_sent_by_phones: 1000, records_stored: 997, records_not_stored: 3, rejected: 1, loss_by_type: { HKQuantityTypeIdentifierStepCount: { files: 1, records_not_stored: 3 } } });
    expect(body.uploads_check).toMatchObject({ files_phones_reported_uploading: 20, files_server_processed: 20 });
    expect(body.stored_data).toMatchObject({ accounts: 3, bytes: 1234, pastDeletionDate: 0 });
    expect(body.problems).toEqual([{ date: v2.date, check: 'records_not_stored', alert: true }, { date: v2.date, check: 'batches_rejected', alert: true }]);
    expect(text).not.toMatch(/uid|email/);
    current = [row];
    await client.close();
  });

  it('filters sync reliability by app version and returns bounded p95 latency', async () => {
    const client = await connect();
    const res = await client.callTool({ name: 'reliability', arguments: { start_date: today, end_date: today, app_version: '1.0.0' } });
    const body = JSON.parse((res.content as { text: string }[])[0]!.text);
    expect(body.sync).toMatchObject({ attempts: 5, successes: 4, failures: 1, p95_duration_upper_bound_ms: 1000 });
    expect(body.notes.join(' ')).toMatch(/filter applies to sync only/);
    await client.close();
  });

  it('rejects customer, malformed, revoked, and rate-limited links with no-store', async () => {
    const post = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect((await post('/analytics-mcp/short')).status).toBe(404);
    expect((await post(`/analytics-mcp/${generateToken()}`)).status).toBe(404);
    const get = await fetch(`${base}/analytics-mcp/${token}`);
    expect(get.status).toBe(405);
    expect(get.headers.get('cache-control')).toBe('no-store');
    limiter.limit = false;
    expect((await post(`/analytics-mcp/${token}`)).status).toBe(429);
    limiter.limit = true;
  });
});
