import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
// @ts-expect-error plain JS module shared with provisioning scripts
import { reviewerBatches, REVIEWER_CATEGORIES } from '../../../../scripts/synthetic/reviewer.mjs';
import { ingestObject } from '../../src/ingest/ingest.js';
import { getNutritionLog, getProfile } from '../../src/query/health.js';
import { deps, makeEnv } from '../helpers/memory.js';

it('ingests reviewer nutrition and profile fixtures through the real parser and queries', async () => {
  const env = makeEnv(Date.UTC(2026, 9, 2));
  env.meta.users.get(env.uid)!.categories = REVIEWER_CATEGORIES;
  for (const lines of (reviewerBatches() as { batchId?: string; type?: string }[][]).slice(-2)) {
    const object = `incoming/${env.uid}/${lines[0]!.batchId}.ndjson.gz`;
    await env.incoming.write(object, gzipSync(lines.map((line) => JSON.stringify(line)).join('\n')));
    expect(await ingestObject(object, { incoming: env.incoming, data: env.data, meta: env.meta, now: () => env.now })).toBe('published');
  }
  const nutrition = await getNutritionLog(deps(env, 'Europe/Berlin'), { start_date: '2024-03-01', end_date: '2024-03-07' });
  expect(nutrition.count).toBe(7);
  expect((nutrition.entries as Record<string, unknown>[])[0]).toMatchObject({ 'EnergyConsumed (kcal)': 600, 'Protein (g)': 30 });
  const profile = await getProfile(deps(env, 'Europe/Berlin'));
  expect(profile.profile).toMatchObject({ dob: '1990-05-01', age_years: 36, sex: 'male', wheelchair: false });
});

it('a reseed replaces a profile a phone uploaded to the reviewer account earlier', async () => {
  const env = makeEnv(Date.UTC(2026, 11, 8));
  env.meta.users.get(env.uid)!.categories = REVIEWER_CATEGORIES;
  const put = async (lines: Record<string, unknown>[]) => {
    const object = `incoming/${env.uid}/${lines[0]!.batchId}.ndjson.gz`;
    await env.incoming.write(object, gzipSync(lines.map((line) => JSON.stringify(line)).join('\n')));
    expect(await ingestObject(object, { incoming: env.incoming, data: env.data, meta: env.meta, now: () => env.now })).toBe('published');
  };
  // What production holds: the old reviewer fixture, then a phone-shaped profile without a birth date, stamped 13 Nov 2026.
  const at = Date.UTC(2026, 10, 13, 6, 58);
  const head = (batchId: string, seq: number) => ({ kind: 'header', schema: 2, batchId, type: '_events_profile', seq, tz: 'Europe/Berlin', createdAt: seq, mode: 'anchored', caughtUp: true });
  await put([head('00000000-0000-4000-8000-000000000001', Date.UTC(2026, 9, 1)), { k: 'ev', ty: 'Profile', s: [Date.UTC(2024, 0, 2)], ids: ['synthetic-reviewer-profile'], meta: [{ dob: '1990-05-01', sex: 'male', wheelchair: false }] }]);
  await put([head('00000000-0000-4000-8000-000000000002', at), { k: 'ev', ty: 'Profile', s: [at], ids: ['profile'], meta: [{ sex: 'male', moveMode: 'activeEnergy' }] }]);
  expect((await getProfile(deps(env, 'Europe/Berlin'))).profile).not.toHaveProperty('dob');
  await put((reviewerBatches() as Record<string, unknown>[][]).at(-1)!);
  expect((await getProfile(deps(env, 'Europe/Berlin'))).profile).toMatchObject({ dob: '1990-05-01', sex: 'male' });
});
