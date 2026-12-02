// Adds up the tokens each eval call used and turns them into estimated dollars at list price (prices.json).
// The result is written to Firestore (aiSpend/{id}) so KROK's spending tracker counts the AI test APIs.
import { readFileSync } from 'node:fs';

const PRICES = JSON.parse(readFileSync(new URL('./prices.json', import.meta.url), 'utf8'));

/** Price per million tokens; a dated model id matches its longest known prefix, an unknown one gets the provider's most expensive price. */
export function priceFor(provider, model) {
  const table = PRICES[provider] ?? {};
  const id = String(model ?? '');
  const match = table[id] ?? Object.entries(table).filter(([k]) => id.startsWith(k)).sort((a, b) => b[0].length - a[0].length)[0]?.[1];
  if (match) return { ...match, known: true };
  const all = Object.values(table);
  if (!all.length) return { input: 0, output: 0, known: false };
  return { ...all.reduce((a, b) => (b.output > a.output ? b : a)), known: false };
}

export class Meter {
  totals = {};

  /** provider: 'anthropic' | 'openai'; usage in that provider's response shape. */
  add(provider, model, usage) {
    if (!usage) return;
    const t = this.totals[provider] ??= { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, costUsd: 0, models: {}, unknownModel: false };
    const cached = usage.input_tokens_details?.cached_tokens ?? 0;
    const u = provider === 'openai'
      ? { input: (usage.input_tokens ?? 0) - cached, output: usage.output_tokens ?? 0, cacheWrite: 0, cacheRead: cached }
      : { input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0 };
    const p = priceFor(provider, model);
    const cost = (u.input * p.input + u.output * p.output + u.cacheWrite * (p.cacheWrite ?? p.input) + u.cacheRead * (p.cacheRead ?? p.input)) / 1e6;
    t.calls++; t.input += u.input; t.output += u.output; t.cacheWrite += u.cacheWrite; t.cacheRead += u.cacheRead; t.costUsd += cost;
    t.models[model] = (t.models[model] ?? 0) + 1;
    if (!p.known) t.unknownModel = true;
  }

  summary() {
    return Object.entries(this.totals)
      .map(([provider, t]) => `${provider}: ${t.calls} calls, ${t.input + t.cacheRead + t.cacheWrite} input / ${t.output} output tokens, about $${t.costUsd.toFixed(3)}${t.unknownModel ? ' (unknown model: priced at the most expensive)' : ''}`)
      .join('\n');
  }
}

/** Writes one aiSpend document per provider through the Firestore REST API (the evals workflow runs as the deploy identity). */
export async function recordSpend(meter, { project, token, runId, now = Date.now(), fetchImpl = fetch }) {
  const date = new Date(now).toISOString().slice(0, 10);
  const expire = new Date(now + 400 * 86_400_000).toISOString();
  const written = [];
  for (const [provider, t] of Object.entries(meter.totals)) {
    const id = `${date}-${runId}-${provider}`.replace(/[^A-Za-z0-9_-]/g, '_');
    const fields = {
      date: { stringValue: date }, at: { integerValue: String(now) }, provider: { stringValue: provider }, source: { stringValue: 'evals' },
      model: { stringValue: Object.keys(t.models).join(',').slice(0, 200) }, calls: { integerValue: String(t.calls) },
      inputTokens: { integerValue: String(t.input) }, outputTokens: { integerValue: String(t.output) },
      cacheWriteTokens: { integerValue: String(t.cacheWrite) }, cacheReadTokens: { integerValue: String(t.cacheRead) },
      costUsd: { doubleValue: Math.round(t.costUsd * 1e6) / 1e6 }, priceKnown: { booleanValue: !t.unknownModel }, expireAt: { timestampValue: expire },
    };
    const url = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/aiSpend/${id}`;
    const res = await fetchImpl(url, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'x-goog-user-project': project }, body: JSON.stringify({ fields }) });
    if (!res.ok) throw new Error(`aiSpend write failed: ${res.status}`);
    written.push(id);
  }
  return written;
}
