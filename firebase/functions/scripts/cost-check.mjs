// Refreshes the spending tracker's numbers (the same work as the rollupCosts job) and prints its state.
// Prints no amounts: GitHub Actions logs of this public repository are public. Ask the KROK Analytics connector for numbers.
// Env: GCP_PROJECT_ID, GOOGLE_OAUTH_ACCESS_TOKEN (deploy identity; reads the billing export, writes costRollups only).
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { RestBigQuery } from '../lib/costs/bigquery.js';
import { rebuildCostRollups } from '../lib/costs/rollup.js';

const projectId = process.env.GCP_PROJECT_ID;
const token = process.env.GOOGLE_OAUTH_ACCESS_TOKEN;
if (!projectId || !token) throw new Error('GCP_PROJECT_ID and GOOGLE_OAUTH_ACCESS_TOKEN are required.');
initializeApp({ projectId });
const res = await rebuildCostRollups(getFirestore(), new RestBigQuery(projectId, async () => token), projectId);
const s = res.status;
const lines = [
  `cost days written: ${res.days} (from ${res.from})`,
  `billing export: ${res.billing.connected ? `connected, ${res.billing.rows} rows, updated ${res.billing.freshAsOf ? new Date(res.billing.freshAsOf).toISOString() : 'never'}` : `NOT connected (${res.billing.reason})`}`,
  `month ${s.month}: Google billing through ${s.billedThrough ?? 'none yet'}, ${s.daysWithBilling} days; budget used ${s.budget ? Math.round(s.spent / s.budget * 100) : 0}%; forecast ${s.forecast === null ? 'n/a' : s.forecast <= s.budget ? 'within budget' : 'OVER budget'}${s.forecastReliable ? '' : ' (not yet reliable)'}`,
  `problems: ${res.problems.map((p) => p.check).join(', ') || 'none'}`,
  `newly alerted: ${res.newProblems.map((p) => p.check).join(', ') || 'none'}`,
];
process.stdout.write(lines.join('\n') + '\n');
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Spending tracker\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`);
}
