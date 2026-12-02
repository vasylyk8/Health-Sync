import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { generateToken, hashToken } from '../../src/auth/tokens.js';
import { handleAnalyticsMcp } from '../../src/analytics/mcp.js';
import { BigQueryError, RestBigQuery, type BigQueryRunner, type BqRow } from '../../src/costs/bigquery.js';
import {
  classify, computeCostDay, costProblems, functionName, monthStatus, readBilling, rebuildCostRollups, spikes,
  type BillingRow, type CostActivity, type CostDay,
} from '../../src/costs/rollup.js';
import { costOverview, costTrend } from '../../src/costs/query.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12); // 2026-12-20 12:00 UTC
const key = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ---- A tiny in-memory Firestore with just what the cost code uses ----------------------------------
type Doc = Record<string, unknown>;
class MemDb {
  data = new Map<string, Map<string, Doc>>();
  col(name: string) { let c = this.data.get(name); if (!c) { c = new Map(); this.data.set(name, c); } return c; }
  collection(name: string) { return new Query(this, name, [], Infinity); }
  batch() {
    const ops: [Ref, Doc][] = [];
    return { set: (ref: Ref, d: Doc) => { ops.push([ref, d]); }, commit: async () => { for (const [r, d] of ops) await r.set(d); } };
  }
}
class Ref {
  constructor(private db: MemDb, readonly col: string, readonly id: string) {}
  async get() { const d = this.db.col(this.col).get(this.id); return { exists: d !== undefined, id: this.id, data: () => d, get: (f: string) => d?.[f] }; }
  async set(d: Doc) { this.db.col(this.col).set(this.id, structuredClone(d)); }
}
class Query {
  constructor(private db: MemDb, private name: string, private filters: [string, string, unknown][], private n: number) {}
  doc(id: string) { return new Ref(this.db, this.name, id); }
  where(f: string, op: string, v: unknown) { return new Query(this.db, this.name, [...this.filters, [f, op, v]], this.n); }
  orderBy() { return this; }
  limit(n: number) { return new Query(this.db, this.name, this.filters, n); }
  async get() {
    const ok = (d: Doc) => this.filters.every(([f, op, v]) => {
      const x = d[f] as string | number;
      return op === '>=' ? x >= (v as string) : op === '<=' ? x <= (v as string) : op === '<' ? x < (v as string) : x === v;
    });
    const docs = [...this.db.col(this.name)].filter(([, d]) => ok(d)).sort(([a], [b]) => a.localeCompare(b)).slice(0, this.n)
      .map(([id, d]) => ({ id, data: () => d, get: (f: string) => d[f] }));
    return { empty: docs.length === 0, size: docs.length, docs };
  }
}

const activity = (over: Partial<CostActivity> = {}): CostActivity => ({ realCalls: 0, internalCalls: 0, realUploads: 0, internalUploads: 0, people28d: null, people7d: null, syncing7d: null, storedPeople: null, storedBytes: null, ...over });
const run = (fn: string) => `//run.googleapis.com/projects/p/locations/europe-west1/services/${fn}`;
const row = (day: string, service: string, sku: string, cost: number, resource: string | null = null, credits = 0, currency = 'USD', rate: number | null = 1): BillingRow =>
  ({ day, service, sku, resource, currency, cost, credits, rate });

describe('cost classification', () => {
  it('names functions from billing resources and sorts lines into compute, overhead, stored data and shared', () => {
    expect(functionName(run('rollupProductAnalytics'))).toBe('rollupproductanalytics');
    expect(functionName('ingest')).toBe('ingest');
    expect(functionName(null)).toBeNull();
    expect(classify('Cloud Run', 'CPU Allocation Time')).toBe('compute');
    expect(classify('Cloud Run Functions', 'Memory')).toBe('compute');
    expect(classify('Cloud Build', 'Build time')).toBe('overhead');
    expect(classify('Cloud Storage', 'Standard Storage Europe Multi-region')).toBe('stored');
    expect(classify('Cloud Storage', 'Multi-Region Standard Class A Operations')).toBe('shared');
    expect(classify('Cloud Firestore', 'Cloud Firestore Read Ops')).toBe('shared');
  });
});

describe('computeCostDay', () => {
  const d = '2026-12-10';
  const billing = [
    row(d, 'Cloud Run', 'CPU', 1, run('ingest')),
    row(d, 'Cloud Run', 'CPU', 2, run('mcp')),
    row(d, 'Cloud Run', 'CPU', 1.3, run('rollupProductAnalytics'), -0.3),
    row(d, 'Cloud Firestore', 'Read Ops', 2),
    row(d, 'Cloud Storage', 'Standard Storage Europe Multi-region', 0.5),
    row(d, 'Cloud Storage', 'Multi-Region Standard Class A Operations', 0.5),
    row(d, 'Cloud Build', 'Build time', 0.3),
  ];
  const ai = [{ date: d, provider: 'anthropic', costUsd: 1, at: Date.parse(d) }];

  it('splits shared costs by compute and estimates the internal-testing share', () => {
    const c = computeCostDay(d, billing, ai, activity({ realCalls: 10, internalCalls: 90, realUploads: 50, internalUploads: 50 }), { currency: 'USD', usdRate: 1 }, NOW);
    expect(c.gcp).toMatchObject({ cost: 7.6, credits: -0.3, net: 7.3 });
    expect(c.total).toBeCloseTo(8.3);
    // compute 4 (net), shared 2.5 → each function carries 1.625 × its compute.
    expect(c.allocation.query).toBeCloseTo(3.25);
    expect(c.allocation.upload).toBeCloseTo(1.625);
    expect(c.allocation.storedData).toBeCloseTo(0.5);
    expect(c.allocation.userDriven).toBeCloseTo(5.375);
    expect(c.allocation.overhead).toBeCloseTo(2.925);
    expect(c.allocation.userDriven + c.allocation.overhead).toBeCloseTo(c.total);
    expect(c.allocation.internalTesting).toBeCloseTo(3.25 * 0.9 + (1.625 + 0.5) * 0.5);
    expect(c.allocation.realUsers).toBeCloseTo(c.allocation.userDriven - c.allocation.internalTesting);
    expect(c.gcp.byFunction[0]).toEqual({ name: 'mcp', cost: 2 });
    expect(c.ai).toMatchObject({ usd: 1, net: 1, runs: 1 });
    expect(c.hasBilling).toBe(true);
  });

  it('converts AI dollars to the billing currency and treats shared costs as overhead when nothing ran', () => {
    const c = computeCostDay(d, [row(d, 'Cloud Firestore', 'Storage', 0.9, null, 0, 'EUR', 0.9)], ai, activity(), { currency: 'USD', usdRate: 1 }, NOW);
    expect(c.currency).toBe('EUR');
    expect(c.ai.net).toBeCloseTo(0.9);
    expect(c.allocation.overhead).toBeCloseTo(1.8);
    expect(c.allocation.userDriven).toBe(0);
  });

  it('marks days without billing rows', () => {
    const c = computeCostDay(d, [], [], activity(), { currency: 'USD', usdRate: 1 }, NOW);
    expect(c).toMatchObject({ hasBilling: false, total: 0, currency: 'USD' });
  });
});

const day = (date: string, total: number, hasBilling = true): CostDay => ({
  ...computeCostDay(date, hasBilling ? [row(date, 'Cloud Firestore', 'Read Ops', total)] : [], [], activity(), { currency: 'USD', usdRate: 1 }, NOW),
});

describe('budget, forecast and alerts', () => {
  const month = Array.from({ length: 18 }, (_, i) => day(key(Date.UTC(2026, 11, 1 + i)), 3));

  it('forecasts the month from billed days and reports thresholds crossed', () => {
    const m = monthStatus(month, NOW);
    expect(m).toMatchObject({ month: '2026-12', spent: 54, billedThrough: '2026-12-18', daysWithBilling: 18, forecastReliable: true, thresholdsCrossed: [50] });
    expect(m.forecast).toBeCloseTo(54 / 18 * 31);
    const problems = costProblems(month, {}, NOW).map((p) => p.check);
    expect(problems).toEqual(['budget_50']);
  });

  it('alerts when the forecast is over budget and on a settled spike', () => {
    const spiky = [...month.slice(0, 17), day('2026-12-18', 30)];
    expect(spikes(spiky).map((s) => s.date)).toEqual(['2026-12-18']);
    const problems = costProblems(spiky, {}, NOW);
    expect(problems.map((p) => p.check)).toEqual(['budget_50', 'budget_80', 'forecast_over_budget', 'daily_spike']);
    expect(problems.find((p) => p.check === 'daily_spike')).toMatchObject({ key: 'daily_spike_2026-12-18', date: '2026-12-18' });
    // A rise of a few cents is never a spike.
    expect(spikes([...Array.from({ length: 10 }, (_, i) => day(key(Date.UTC(2026, 11, 1 + i)), 0.01)), day('2026-12-11', 0.5)])).toEqual([]);
  });

  it('reports a silent billing export or missing AI metering only after they have worked once', () => {
    expect(costProblems([], {}, NOW)).toEqual([]);
    const stale = costProblems([], { exportSeenAt: NOW - 30 * DAY, exportFreshAsOf: NOW - 3 * DAY, exportChangedAt: NOW - 3 * DAY, aiSpendSeenAt: NOW - 30 * DAY, lastAiSpendAt: NOW - 10 * DAY }, NOW);
    expect(stale.map((p) => p.check)).toEqual(['export_stale', 'ai_spend_missing']);
    // While Google fills in history, its export times are weeks old but still moving: not stale.
    expect(costProblems([], { exportSeenAt: NOW - DAY, exportFreshAsOf: NOW - 18 * DAY, exportChangedAt: NOW - 3_600_000 }, NOW)).toEqual([]);
  });
});

// ---- The billing export ---------------------------------------------------------------------------
class FakeBq implements BigQueryRunner {
  constructor(private rows: BqRow[], private table: string | null = 'gcp_billing_export_resource_v1_ABC', private fail?: number) {}
  calls: string[] = [];
  async query(sql: string): Promise<BqRow[]> {
    this.calls.push(sql);
    if (this.fail) throw new BigQueryError(this.fail, 'nope');
    if (sql.includes('INFORMATION_SCHEMA')) return this.table ? [{ table_name: this.table }] : [];
    if (sql.includes('MAX(export_time)')) return [{ fresh: NOW - 3_600_000 }];
    return this.rows;
  }
}

describe('reading the billing export', () => {
  it('reports why it is not connected', async () => {
    expect(await readBilling(new FakeBq([], null), 'p', '2026-12-01', '2026-12-20')).toMatchObject({ connected: false, reason: 'export_not_enabled' });
    expect(await readBilling(new FakeBq([], 'x', 404), 'p', '2026-12-01', '2026-12-20')).toMatchObject({ connected: false, reason: 'dataset_missing' });
    await expect(readBilling(new FakeBq([], 'x', 500), 'p', '2026-12-01', '2026-12-20')).rejects.toThrow();
  });

  it('reads only this project\'s rows', async () => {
    const bq = new FakeBq([{ day: '2026-12-19', service: 'Cloud Run', sku: 'CPU', resource: run('mcp'), currency: 'USD', cost: 0.2, credits: -0.05, rate: 1 }]);
    const res = await readBilling(bq, 'krok-test', '2026-12-01', '2026-12-20');
    expect(res).toMatchObject({ connected: true, freshAsOf: NOW - 3_600_000, rows: [{ day: '2026-12-19', cost: 0.2, credits: -0.05 }] });
    expect(bq.calls[1]).toMatch(/project\.id = @project/);
    expect(bq.calls[1]).toMatch(/krok-test\.billing_export\.gcp_billing_export_resource_v1_ABC/);
  });

  it('REST client converts types, polls and pages', async () => {
    const replies = [
      { jobComplete: false, jobReference: { jobId: 'j1' } },
      { jobComplete: true, jobReference: { jobId: 'j1' }, schema: { fields: [{ name: 'day', type: 'STRING' }, { name: 'cost', type: 'FLOAT' }, { name: 'fresh', type: 'TIMESTAMP' }] },
        rows: [{ f: [{ v: '2026-12-01' }, { v: '1.5' }, { v: '1.7E9' }] }], pageToken: 'next' },
      { jobComplete: true, schema: { fields: [{ name: 'day', type: 'STRING' }, { name: 'cost', type: 'FLOAT' }, { name: 'fresh', type: 'TIMESTAMP' }] }, rows: [{ f: [{ v: '2026-12-02' }, { v: null }, { v: null }] }] },
    ];
    const urls: string[] = [];
    const fake = (async (url: string) => { urls.push(url); return new Response(JSON.stringify(replies.shift())); }) as unknown as typeof fetch;
    const rows = await new RestBigQuery('p', async () => 't', 'EU', fake).query('SELECT 1');
    expect(rows).toEqual([{ day: '2026-12-01', cost: 1.5, fresh: 1_700_000_000_000 }, { day: '2026-12-02', cost: null, fresh: null }]);
    expect(urls[1]).toMatch(/queries\/j1\?location=EU/);
    expect(urls[2]).toMatch(/pageToken=next/);
    const denied = (async () => new Response(JSON.stringify({ error: { message: 'Access Denied' } }), { status: 403 })) as unknown as typeof fetch;
    await expect(new RestBigQuery('p', async () => 't', 'EU', denied).query('x')).rejects.toMatchObject({ status: 403 });
  });
});

describe('rebuildCostRollups', () => {
  it('rewrites this and last month, writes days with activity and sends each alert once', async () => {
    const db = new MemDb();
    const billingRows: BqRow[] = [];
    for (let t = Date.UTC(2026, 11, 1); t <= Date.UTC(2026, 11, 19); t += DAY) {
      billingRows.push({ day: key(t), service: 'Cloud Run', sku: 'CPU', resource: run('mcp'), currency: 'USD', cost: 2, credits: 0, rate: 1 });
      billingRows.push({ day: key(t), service: 'Cloud Firestore', sku: 'Read Ops', resource: null, currency: 'USD', cost: 1, credits: 0, rate: 1 });
    }
    db.col('analyticsRollups').set('2026-12-19', { date: '2026-12-19', usage: { calls: 10, internalCalls: 30 }, records: { batches: 5, internalBatches: 5 }, people: { active28d: 3, active7d: 3, syncing7d: 3 },
      stored: { people: 3, bytes: 2e9, workoutRawBytes: 0 } });
    db.col('aiSpend').set('run1', { date: '2026-12-15', provider: 'anthropic', costUsd: 2.5, at: Date.UTC(2026, 11, 15, 6) });
    const bq = new FakeBq(billingRows);
    const first = await rebuildCostRollups(db as never, bq, 'p', NOW);
    expect(first.from).toBe('2026-11-01');
    expect(first.days).toBe(50);
    expect(first.billing).toMatchObject({ connected: true, rows: 38 });
    expect(first.status).toMatchObject({ month: '2026-12', spent: 59.5, billedThrough: '2026-12-19' });
    expect(first.newProblems.map((p) => p.check)).toEqual(['budget_50']);
    const d19 = db.col('costRollups').get('2026-12-19') as unknown as CostDay;
    expect(d19.activity).toMatchObject({ realCalls: 10, internalCalls: 30, people28d: 3 });
    expect(d19.allocation.internalTesting).toBeCloseTo(3 * 0.75);
    expect(db.col('costState').get('main')).toMatchObject({ exportSeenAt: NOW, exportFreshAsOf: NOW - 3_600_000, exportChangedAt: NOW, aiSpendSeenAt: NOW });

    const second = await rebuildCostRollups(db as never, bq, 'p', NOW + 6 * 3_600_000);
    expect(second.from).toBe('2026-11-01');
    expect(second.problems.map((p) => p.check)).toEqual(['budget_50']);
    expect(second.newProblems).toEqual([]);
    expect(db.col('costState').get('main')).toMatchObject({ exportChangedAt: NOW });
    // Two days later with no new export rows, the tracker says it is blind.
    const later = await rebuildCostRollups(db as never, bq, 'p', NOW + 2 * DAY + 3_600_000);
    expect(later.newProblems.map((p) => p.check)).toContain('export_stale');
  });

  it('works before the billing export is connected', async () => {
    const db = new MemDb();
    const res = await rebuildCostRollups(db as never, new FakeBq([], null), 'p', NOW);
    expect(res.billing).toMatchObject({ connected: false, reason: 'export_not_enabled' });
    expect(res.newProblems).toEqual([]);
  });
});

// ---- Answers through the analytics connector ------------------------------------------------------
describe('cost tools', () => {
  const db = new MemDb();
  const token = generateToken();
  let server: Server, base: string;
  beforeAll(async () => {
    db.col('analyticsTokens').set(hashToken(token), {});
    for (let i = 0; i < 20; i++) {
      const date = key(Date.UTC(2026, 10, 15 + i));
      const c = computeCostDay(date, [row(date, 'Cloud Run', 'CPU', i === 19 ? 9 : 1, run('mcp')), row(date, 'Cloud Run', 'CPU', 0.5, run('rollupProductAnalytics'))], [],
        activity({ realCalls: 10, internalCalls: 10, realUploads: 4, internalUploads: 4, people28d: 4, storedBytes: 1e9 }), { currency: 'USD', usdRate: 1 }, NOW);
      db.col('costRollups').set(date, c as unknown as Doc);
    }
    db.col('costState').set('main', { exportFreshAsOf: NOW });
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      await handleAnalyticsMcp(Object.assign(req, { body }), res, { db: db as never, limiter: { hit: async () => true } as never });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => server.close());

  it('answers spending, cost per person and unit costs without identifiers', async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/analytics-mcp/${token}`)));
    const res = await client.callTool({ name: 'cost_overview', arguments: { start_date: '2026-11-15', end_date: '2026-12-04' } });
    expect(res.isError).not.toBe(true);
    const text = (res.content as { text: string }[])[0]!.text;
    const body = JSON.parse(text);
    expect(body.spend).toMatchObject({ total: 38, google_cloud: 38, ai_test_apis: 0 });
    expect(body.by_function[0]).toEqual({ name: 'mcp', cost: 28 });
    expect(body.per_person.active_people_28d).toBe(4);
    expect(body.per_person.all_in_monthly).toBeCloseTo(38 / 20 * 30.4 / 4, 3);
    // Half the mcp calls were internal testing.
    expect(body.who_caused_it.internal_testing).toBeCloseTo(14);
    expect(body.unit_costs.per_1000_assistant_calls).toBeCloseTo(28 / 400 * 1000, 2);
    expect(body.projection_monthly.people_1000).toBeGreaterThan(body.projection_monthly.people_100);
    expect(body.data_notes.join(' ')).toMatch(/Small sample: 4 active people/);
    expect(text).not.toMatch(/uid|email/);
    const trend = await client.callTool({ name: 'cost_trend', arguments: { start_date: '2026-11-25', end_date: '2026-12-04' } });
    const t = JSON.parse((trend.content as { text: string }[])[0]!.text);
    expect(t.daily).toHaveLength(10);
    expect(t.change_from_previous).toBeCloseTo(8);
    expect(t.biggest_changes.by_function.increases[0]).toEqual({ name: 'mcp', change: 8 });
    expect(t.spikes.map((s: { date: string }) => s.date)).toEqual(['2026-12-04']);
    const def = await client.callTool({ name: 'metric_definition', arguments: { name: 'cost_per_person_variable' } });
    expect((def.content as { text: string }[])[0]!.text).toMatch(/each extra person adds/);
    await client.close();
  });

  it('says when there is no cost data yet', async () => {
    await expect(costOverview(new MemDb() as never, '2026-01-01', '2026-01-31', NOW)).rejects.toMatchObject({ code: 'no_data' });
    await expect(costTrend(db as never, '2026-01-01', '2027-06-01')).rejects.toMatchObject({ code: 'bad_request' });
  });
});
