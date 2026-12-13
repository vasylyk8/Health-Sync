import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { TOKEN_RE, hashToken, type RateLimiter } from '../auth/tokens.js';
import { ANALYTICS_INSTRUCTIONS, INSIGHTS_INSTRUCTIONS, METRIC_DEFINITIONS } from './contract.js';
import { activationFunnel, AnalyticsQueryError, dataIntegrity, metricDefinition, reliability, retention, usageOverview } from './query.js';
import { costOverview, costTrend } from '../costs/query.js';
import { log } from '../log.js';
import { workoutAreas } from '../insights/areas.js';
import { audienceOverview, userDetail, userList, usagePatterns } from '../insights/owner.js';
import { androidDemand } from '../demand/demand.js';
import { stravaOverview } from './strava.js';
import { listFeedback } from '../feedback/feedback.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('UTC date, YYYY-MM-DD');
const output = z.object({}).passthrough();

function result(value: unknown) {
  return { structuredContent: value as Record<string, unknown>, content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function buildServer(db: Firestore, insights: boolean): McpServer {
  const server = new McpServer({ name: 'krok-analytics', version: '2.0.0' }, { instructions: insights ? INSIGHTS_INSTRUCTIONS : ANALYTICS_INSTRUCTIONS });
  const register = (name: string, title: string, description: string, inputSchema: z.ZodRawShape, run: (a: Record<string, unknown>) => Promise<unknown> | unknown) => {
    server.registerTool(name, { title, description, inputSchema, outputSchema: output,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, _meta: { securitySchemes: [{ type: 'noauth' }] } },
    (async (args: Record<string, unknown>) => {
      try { return result(await run(args ?? {})); }
      catch (err) {
        const known = err instanceof AnalyticsQueryError;
        if (!known) log.error('analytics tool failed', { tool: name, code: (err as { code?: string }).code ?? 'internal' });
        const body = { error: known ? err.code : 'internal', message: known ? err.message : 'Analytics could not be read. Try a shorter period.' };
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(body) }] };
      }
    }) as never);
  };
  register('usage_overview', 'Usage overview', 'People (new, deleted, distinct active in the last 7 and 28 days, syncing), installs by channel, estimated questions, tool calls with success and complete-data rates, and provider mix for up to 90 days. Internal accounts are excluded.',
    { start_date: date, end_date: date }, (a) => usageOverview(db, String(a.start_date), String(a.end_date)));
  register('activation_funnel', 'Activation funnel', 'Install cohort progress (by first-open day) through Health connection, Apple linking (apple_page_passed also counts installs that restored an existing account: use it for the Apple-page drop-off), first usable sync, assistant connection, and activation; installs that restored an existing account; installs by channel. Optional app-version cohort filter.',
    { start_date: date, end_date: date, app_version: z.string().max(32).optional() },
    (a) => activationFunnel(db, String(a.start_date), String(a.end_date), a.app_version as string | undefined));
  register('retention', 'W1 and W4 retention', 'Query retention for activation cohorts. Immature cohorts are excluded from denominators.',
    { start_date: date, end_date: date }, (a) => retention(db, String(a.start_date), String(a.end_date)));
  register('reliability', 'Sync and MCP reliability', 'Sync and MCP success rates and mean wall-clock duration. Contains no Health values or tool arguments.',
    { start_date: date, end_date: date, app_version: z.string().max(32).optional() }, (a) => reliability(db, String(a.start_date), String(a.end_date), a.app_version as string | undefined));
  register('data_integrity', 'Data integrity', 'Whether the records phones sent were stored (per upload file and data type), files phones uploaded vs files the server processed, a snapshot of stored data (bytes, records received, accounts fully synced / catching up / not syncing, accounts past the deletion date), and problems found per day. Counts only; no Health values.',
    { start_date: date, end_date: date }, (a) => dataIntegrity(db, String(a.start_date), String(a.end_date)));
  register('cost_overview', 'Spending and cost per person', 'What KROK spent (Google Cloud plus the AI test APIs) in a period of up to 400 days: month to date against the monthly budget with a month-end forecast, spend by service, function and SKU, who caused it (real people, internal testing, overhead), cost per active person, unit costs per assistant call, upload and GB stored, and a projection for 100 / 1,000 / 10,000 people. Aggregates only.',
    { start_date: date, end_date: date }, (a) => costOverview(db, String(a.start_date), String(a.end_date)));
  register('cost_trend', 'Spending trend', 'Daily spending for a period of up to 400 days, the change from the previous period of the same length, the biggest increases and decreases by service, function and SKU, and days flagged as spikes.',
    { start_date: date, end_date: date }, (a) => costTrend(db, String(a.start_date), String(a.end_date)));
  register('metric_definition', 'Define a metric', 'Exact numerator, denominator, and interpretation for one KROK product or cost metric.',
    { name: z.enum(Object.keys(METRIC_DEFINITIONS) as [keyof typeof METRIC_DEFINITIONS, ...(keyof typeof METRIC_DEFINITIONS)[]]) },
    (a) => metricDefinition(a.name as keyof typeof METRIC_DEFINITIONS));
  register('usage_patterns', 'Question topics and usage patterns', 'For everyone (no individual rows), up to 90 days: questions by topic (worked out from the KROK tool used, never the question text), how often people ask, screens viewed, answers to the insights and notification prompts, notification taps, exit reasons, the top-user card (people shown it, people who sent a message from it, people who tapped Not now), buttons and switches used, how long the app stays open, what starts syncs, AI tool calls by tool and failed calls by reason.',
    { start_date: date, end_date: date }, (a) => usagePatterns(db, String(a.start_date), String(a.end_date)));
  register('android_demand', 'Android demand test', 'Up to 400 days: how new visitors on the connect page chose between iPhone and Android (per connection attempt, by assistant and device), existing users who connected, Android sign-ups (counts only, never emails) and what records their workouts, counted App Store redirects per button, and the agreed decision rule. No cookies or IP addresses are behind these numbers.',
    { start_date: date, end_date: date }, (a) => androidDemand(db, String(a.start_date), String(a.end_date)));
  register('strava_overview', 'Strava push (pilot)', 'How people use automatic push to Strava, up to 90 days: funnel from the Strava screen to connecting to the first workout handed over, handovers per person and week, why workouts were or were not queued, settings chosen, answers to new-type prompts, retries before handover and disconnects. KROK\'s own events only: what Strava did with an upload is not included. Groups under 5 people are withheld.',
    { start_date: date, end_date: date }, (a) => stravaOverview(db, String(a.start_date), String(a.end_date)));
  register('feedback', 'Messages from people', 'Messages people sent from the KROK app ("Message us" and the top-user card asking what to build next), newest first: text, whether the sender was a top user, the reply email only if they asked for a reply, and app version. Never an account ID. Each call is recorded.',
    { days: z.number().int().min(1).max(365).optional() }, (a) => listFeedback(db, (a.days as number | undefined) ?? 30));
  if (!insights) return server;
  register('audience_overview', 'Who opted in: overview', 'How many people said yes to "Help us build a better KROK", and across them: age bands, sex, sports, weekly training hours, running volume, source apps and devices, assistants and question frequency.',
    {}, () => audienceOverview(db));
  register('workout_areas', 'Where opted-in people work out', 'Rough areas where people who agreed to share rough workout areas work out, last 12 months: squares of about 1 km (only where at least 3 different people worked out) and about 5 km (all). Route starts and finishes left out; counts only. One person\'s own 5 km areas are in user_detail.',
    {}, () => workoutAreas(db));
  register('user_list', 'People who opted in', 'One row per person who said yes, by random label (never an account ID): age, sex, sports, weekly training hours, assistants, last active, questions in the last 28 days. Optional filters. Each call is recorded.',
    { sport: z.string().max(40).optional(), assistant: z.enum(['claude', 'chatgpt']).optional(), sex: z.string().max(20).optional(), min_age: z.number().int().min(0).max(120).optional(),
      max_age: z.number().int().min(0).max(120).optional(), active_within_days: z.number().int().min(1).max(365).optional(), limit: z.number().int().min(1).max(500).optional() },
    (a) => userList(db, a));
  register('user_detail', 'One opted-in person', 'The full insights profile of one person who said yes, by label from user_list: age, sex, height, weight history, training by sport and week, running pace and heart rate, sleep, resting HR, HRV, VO2 max, steps, source apps and devices, and usage. Each call is recorded.',
    { label: z.string().regex(/^[0-9a-f]{10}$/) }, (a) => userDetail(db, String(a.label)));
  return server;
}

function send(res: ServerResponse, status: number, body: object) {
  res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body));
}

const invalidHits = new Map<string, { window: number; count: number }>();
function invalidAllowed(ip: string, now = Date.now()): boolean {
  const window = Math.floor(now / 60_000), current = invalidHits.get(ip);
  if (!current || current.window !== window) {
    if (invalidHits.size > 10_000) invalidHits.clear();
    invalidHits.set(ip, { window, count: 1 }); return true;
  }
  current.count++; return current.count <= 30;
}

export async function handleAnalyticsMcp(req: IncomingMessage & { body?: unknown }, res: ServerResponse, deps: { db: Firestore; limiter: RateLimiter; insights?: boolean }): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const match = /^\/analytics-mcp\/([^/?#]+)\/?(?:[?#].*)?$/.exec(req.url ?? '');
  const token = match?.[1] ?? '';
  const ip = (String(req.headers['x-forwarded-for'] ?? '').split(',')[0] || req.socket.remoteAddress || '?').trim();
  if (!TOKEN_RE.test(token)) {
    if (!invalidAllowed(ip)) return send(res, 429, { error: 'too_many_requests' });
    return send(res, 404, { error: 'not_found', message: 'This KROK Analytics link is not valid.' });
  }
  const hash = hashToken(token);
  const snap = await deps.db.collection('analyticsTokens').doc(hash).get();
  if (!snap.exists || snap.get('revokedAt')) {
    if (!invalidAllowed(ip)) return send(res, 429, { error: 'too_many_requests' });
    return send(res, 404, { error: 'not_found', message: 'This KROK Analytics link is not valid.' });
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'method_not_allowed' }); }
  if (!await deps.limiter.hit(`analytics_mcp_${hash.slice(0, 32)}`, 60, 60_000)) {
    res.setHeader('Retry-After', '60'); return send(res, 429, { error: 'too_many_requests' });
  }
  const server = buildServer(deps.db, deps.insights === true);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
