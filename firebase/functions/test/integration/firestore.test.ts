import { beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { FirestoreMeta } from '../../src/store/firestore.js';
import { emptyManifest } from '../../src/store/types.js';
import { beginDeletion, createConnectorLink, disconnect, purgeUserData, registerDevice, setCategories, setInsightsConsent, setRaceGoal, sweepDeletions } from '../../src/account.js';
import { INSIGHTS_NOTICE_VERSIONS } from '../../src/analytics/contract.js';
import { FirestoreTokens, hashToken } from '../../src/auth/tokens.js';
import { DEFAULT_CATEGORIES } from '../../src/config.js';
import { DirBlobs } from '../helpers/memory.js';
import { KrokOAuth, DEFAULT_SCOPES, pkceChallenge } from '../../src/auth/oauth.js';
import { FirestoreOAuthStore } from '../../src/auth/oauth-store.js';
import { generateToken } from '../../src/auth/tokens.js';
import type { Response } from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getAuth } from 'firebase-admin/auth';
import { recordProductEvent } from '../../src/analytics/events.js';
import { releasePendingRestores } from '../../src/analytics/archive.js';
import { buildInsightsProfileFor, buildInsightsProfiles } from '../../src/insights/profile.js';
import { consentThenQueue, type Enqueue } from '../../src/insights/on-consent.js';
import { startSynthetic } from '../helpers/synthetic.js';
import { audienceOverview, userDetail, userList } from '../../src/insights/owner.js';
import { sendNews, setPushSettings, syncStoppedAlerts } from '../../src/push/push.js';
import { rebuildAnalyticsRollups } from '../../src/analytics/rollup.js';
import { DemandStore, androidDemand, emailKey } from '../../src/demand/demand.js';

if (!getApps().length) initializeApp({ projectId: 'demo-health-sync' });
const db = getFirestore();
const meta = new FirestoreMeta(db);
const DAY = 86_400_000;

beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-health-sync/databases/(default)/documents`, { method: 'DELETE' });
});

const add = (m: ReturnType<typeof emptyManifest>, path: string) => ({ ...m, version: m.version + 1, files: { ...m.files, '2024-06': [...(m.files['2024-06'] ?? []), { path, bytes: 1 }] } });

async function oauthCredentials() {
  await registerDevice(db, 'oauth-user', 'UTC');
  const oauth = new KrokOAuth(new FirestoreOAuthStore(db), 'https://krok.test');
  const callback = 'https://claude.ai/api/mcp/auth_callback';
  const client = await oauth.clientsStore.registerClient({ redirect_uris: [callback], token_endpoint_auth_method: 'none' });
  let cookie = '', request = '';
  await oauth.authorize(client, { redirectUri: callback, scopes: DEFAULT_SCOPES, codeChallenge: pkceChallenge(generateToken()), resource: new URL(oauth.resource) }, {
    cookie: (_key: string, value: string) => { cookie = value; },
    redirect: (_status: number, location: string) => { request = new URL(location).searchParams.get('request')!; },
  } as unknown as Response);
  const redirect = new URL(await oauth.finishConsent(request, cookie, 'oauth-user', true));
  const credentials = await oauth.exchangeAuthorizationCode(client, redirect.searchParams.get('code')!, undefined, callback, new URL(oauth.resource));
  return { oauth, client, credentials };
}

describe('OAuth on real Firestore transactions', () => {
  it('provisions a dedicated emulator reviewer and refuses to overwrite a non-synthetic account', async () => {
    const run = promisify(execFile);
    const uid = 'krok-reviewer-integration';
    const env = { ...process.env, GCP_PROJECT_ID: 'demo-health-sync', KROK_REVIEWER_UID: uid,
      KROK_REVIEWER_EMAIL: 'integration-reviewer@example.test', KROK_REVIEWER_PASSWORD: 'Emulator-only-reviewer-password-123' };
    await run(process.execPath, ['scripts/prepare-reviewer.mjs', '--apply'], { env });
    expect((await getAuth().getUser(uid)).customClaims?.krokReviewer).toBe(true);
    expect((await db.doc(`users/${uid}`).get()).get('synthetic')).toBe(true);
    await run(process.execPath, ['scripts/prepare-reviewer.mjs', '--apply'], { env });
    expect((await db.doc(`users/${uid}`).get()).get('oauthEpochs.claude')).toBe(1);
    const beforeReuse = (await getAuth().getUser(uid)).tokensValidAfterTime;
    await run(process.execPath, ['scripts/prepare-reviewer.mjs', '--apply', '--reuse', '--reseed'], { env });
    expect((await db.doc(`users/${uid}`).get()).get('oauthEpochs.claude')).toBe(1);
    expect((await getAuth().getUser(uid)).tokensValidAfterTime).toBe(beforeReuse);
    expect((await db.doc(`users/${uid}`).get()).get('categories')).toEqual(['core', 'nutrition', 'profile']);
    // Never convert an ordinary/customer account into a reviewer by accident.
    await db.doc(`users/${uid}`).update({ synthetic: false });
    await expect(run(process.execPath, ['scripts/prepare-reviewer.mjs', '--apply'], { env })).rejects.toThrow();
    await getAuth().deleteUser(uid);
  });
  it('persists omitted optional fields, hashed credentials and TTL timestamps', async () => {
    const { oauth, credentials } = await oauthCredentials();
    expect((await oauth.verifyAccessToken(credentials.access_token)).extra?.uid).toBe('oauth-user');
    const record = await db.doc(`oauthCredentials/${hashToken(credentials.access_token)}`).get();
    expect(record.get('expireAt').toMillis()).toBe(record.get('expires'));
    expect((await db.doc(`oauthCredentials/${credentials.access_token}`).get()).exists).toBe(false);
    expect((await db.collection('users/oauth-user/oauthGrants').get()).size).toBe(1);
  });
  it('atomically rotates refresh credentials and persists grant revocation on concurrent replay', async () => {
    const { oauth, client, credentials } = await oauthCredentials();
    const results = await Promise.allSettled([0, 1].map(() => oauth.exchangeRefreshToken(client, credentials.refresh_token!, undefined, new URL(oauth.resource))));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const winner = results.find((result) => result.status === 'fulfilled');
    if (winner?.status === 'fulfilled') await expect(oauth.verifyAccessToken(winner.value.access_token)).rejects.toThrow(/disconnected/);
  });
  it('disconnect invalidates OAuth even when there is no legacy link', async () => {
    const { oauth, credentials } = await oauthCredentials();
    await disconnect(db, 'oauth-user', 'claude');
    await expect(oauth.verifyAccessToken(credentials.access_token)).rejects.toThrow(/disconnected/);
  });
  it('ignores disconnect and deletion for the shared review account', async () => {
    const reviewer = 'krok-reviewer-directory';
    await db.doc(`users/${reviewer}`).set({ generation: 1, deleting: false, createdAt: 1, lastVisibleAt: null, tz: 'UTC', connections: {}, links: {}, synthetic: true });
    await disconnect(db, reviewer, 'claude');
    await beginDeletion(db, reviewer);
    expect((await db.doc(`users/${reviewer}`).get()).data()).toMatchObject({ deleting: false, generation: 1 });
    expect((await db.doc(`users/${reviewer}`).get()).get('oauthEpochs')).toBeUndefined();
  });
  it('deletion stops access immediately and removes credentials outside the user subtree', async () => {
    const { oauth, credentials } = await oauthCredentials();
    await db.doc('oauthCredentials/other-user-credential').set({ uid: 'other-user' });
    await db.doc('oauthDeviceCodes/oauth-user-device').set({ uid: 'oauth-user', expireAt: new Date(Date.now() + 60_000) });
    await db.doc('oauthDeviceCodes/other-user-device').set({ uid: 'other-user', expireAt: new Date(Date.now() + 60_000) });
    await beginDeletion(db, 'oauth-user');
    await expect(oauth.verifyAccessToken(credentials.access_token)).rejects.toThrow(/disconnected/);
    await purgeUserData({ db, incoming: new DirBlobs(), data: new DirBlobs(), deleteAuthUser: async () => undefined }, 'oauth-user');
    expect((await db.collection('oauthCredentials').where('uid', '==', 'oauth-user').get()).empty).toBe(true);
    expect((await db.collection('oauthDeviceCodes').where('uid', '==', 'oauth-user').get()).empty).toBe(true);
    expect((await db.collection('users/oauth-user/oauthGrants').get()).empty).toBe(true);
    expect((await db.doc('oauthCredentials/other-user-credential').get()).exists).toBe(true);
    expect((await db.doc('oauthDeviceCodes/other-user-device').get()).exists).toBe(true);
  });
});

describe('FirestoreMeta.publish', () => {
  it('publishes, rejects duplicates and discards after a deletion started', async () => {
    await registerDevice(db, 'u1', 'Europe/Berlin');
    const args = { uid: 'u1', type: 'HR', batchId: 'b1', generation: 1, mutate: (m: ReturnType<typeof emptyManifest>) => add(m, 'p1') };
    expect(await meta.publish(args)).toBe('published');
    expect(await meta.publish(args)).toBe('duplicate');
    expect(await meta.batchState('u1', 'b1')).toBe('published');
    await beginDeletion(db, 'u1');
    expect(await meta.publish({ ...args, batchId: 'b2', mutate: (m) => add(m, 'p2') })).toBe('discarded');
    expect((await meta.getManifest('u1', 'HR'))!.files['2024-06']).toHaveLength(1);
  });

  it('marks the first queryable publish as first-sync-ready exactly once', async () => {
    await registerDevice(db, 'analytics-sync', 'UTC');
    await meta.publish({ uid: 'analytics-sync', type: 'HR', batchId: 's1', generation: 1, mutate: (m) => add(m, 'p1'), userPatch: { lastVisibleAt: 1000 } });
    expect((await db.doc('users/analytics-sync').get()).get('analytics.firstSyncReadyAt')).toBe(1000);
    await meta.publish({ uid: 'analytics-sync', type: 'HR', batchId: 's2', generation: 1, mutate: (m) => add(m, 'p2'), userPatch: { lastVisibleAt: 2000 } });
    expect((await db.doc('users/analytics-sync').get()).get('analytics.firstSyncReadyAt')).toBe(1000);
  });

  it('round-trips coverage intervals (Firestore forbids nested arrays)', async () => {
    await registerDevice(db, 'u3', 'UTC');
    const mutate = (m: ReturnType<typeof emptyManifest>) => ({
      ...add(m, 'p1'),
      coverage: { ...m.coverage, intervals: [[0, 1000], [2000, 3000]] as [number, number][], statsIntervals: [[0, 5000]] as [number, number][], earliest: 1 },
    });
    expect(await meta.publish({ uid: 'u3', type: 'HR', batchId: 'b1', generation: 1, mutate })).toBe('published');
    const man = (await meta.getManifest('u3', 'HR'))!;
    expect(man.coverage.intervals).toEqual([[0, 1000], [2000, 3000]]);
    expect(man.coverage.statsIntervals).toEqual([[0, 5000]]);
    expect((await meta.listManifests('u3'))[0]!.coverage.intervals).toHaveLength(2);
  });

  it('handles concurrent publishes without losing files', async () => {
    await registerDevice(db, 'u2', 'UTC');
    await Promise.all(Array.from({ length: 8 }, (_, i) =>
      meta.publish({ uid: 'u2', type: 'HR', batchId: `b${i}`, generation: 1, mutate: (m) => add(m, `p${i}`) })));
    const man = (await meta.getManifest('u2', 'HR'))!;
    expect(man.files['2024-06']!.map((f) => f.path).sort()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
    expect(man.version).toBe(8);
  });

  it('publishes another service\'s data only for the current connection, and purges only older connections', async () => {
    await registerDevice(db, 'src1', 'UTC');
    const type = 'ext.polar.workout';
    const pub = (batchId: string, connVersion: number) => meta.publish({ uid: 'src1', type, batchId, generation: 1, connection: { provider: 'polar', connVersion }, mutate: (m) => add(m, batchId) });
    expect(await pub('b0', 1)).toBe('discarded');
    await db.doc('users/src1/integrations/polar').set({ provider: 'polar', connVersion: 1 });
    expect(await pub('b1', 1)).toBe('published');
    expect(await meta.getManifest('src1', type)).toMatchObject({ connVersion: 1 });
    // Reconnected: the old connection's late write is discarded, the new one replaces the manifest.
    await db.doc('users/src1/integrations/polar').set({ provider: 'polar', connVersion: 2 });
    expect(await pub('b2', 1)).toBe('discarded');
    expect(await pub('b3', 2)).toBe('published');
    expect((await meta.getManifest('src1', type))!.files['2024-06']!.map((f) => f.path)).toEqual(['b3']);
    expect(await meta.deleteManifestUpTo('src1', type, 1)).toBe(false);
    expect(await meta.getManifest('src1', type)).toMatchObject({ connVersion: 2 });
    expect(await meta.deleteManifestUpTo('src1', type, 2)).toBe(true);
    expect(await meta.getManifest('src1', type)).toBeNull();
  });

  it('swaps compacted files while keeping files published meanwhile', async () => {
    await registerDevice(db, 'u3', 'UTC');
    for (const i of [1, 2, 3]) await meta.publish({ uid: 'u3', type: 'HR', batchId: `b${i}`, generation: 1, mutate: (m) => add(m, `p${i}`) });
    expect(await meta.swapFiles('u3', 'HR', '2024-06', ['p1', 'p2'], { path: 'merged', bytes: 2 })).toBe(true);
    expect(await meta.swapFiles('u3', 'HR', '2024-06', ['p1'], null)).toBe(false);
    expect((await meta.getManifest('u3', 'HR'))!.files['2024-06']!.map((f) => f.path)).toEqual(['p3', 'merged']);
  });
});

describe('accounts', () => {
  it('records allowlisted product events idempotently and rolls up identifier-free aggregates', async () => {
    const now = Date.UTC(2026, 8, 1, 12);
    expect(await recordProductEvent(db, 'analytics-user', { name: 'app_opened', appVersion: '1.0.0' }, now)).toEqual({ recorded: true });
    // Every open is stored; firstOpenedAt stays the first and lastOpenedAt is the latest (never moves backwards).
    expect(await recordProductEvent(db, 'analytics-user', { name: 'app_opened', appVersion: '1.0.0' }, now + 1)).toEqual({ recorded: true });
    await recordProductEvent(db, 'analytics-user', { name: 'app_opened', appVersion: '1.0.0' }, now + 5_000);
    await recordProductEvent(db, 'analytics-user', { name: 'app_opened', appVersion: '1.0.0' }, now + 2_000);
    const opened = (await db.collection('users').doc('analytics-user').get()).get('analytics');
    expect(opened.firstOpenedAt).toBe(now);
    expect(opened.lastOpenedAt).toBe(now + 5_000);
    expect((await db.collection('productEvents').where('uid', '==', 'analytics-user').where('name', '==', 'app_opened').get()).size).toBe(4);
    await recordProductEvent(db, 'analytics-user', { name: 'health_connect_started', appVersion: '1.0.0' }, now + 2);
    await recordProductEvent(db, 'analytics-user', { name: 'sync_finished', appVersion: '1.0.0', outcome: 'success', durationMs: 400 }, now + 3);
    const tokens = new FirestoreTokens(db);
    await tokens.touch('analytics-user', 'claude', now + 4);
    await tokens.record({ uid: 'analytics-user', provider: 'claude', tool: 'get_workouts', ok: true, ms: 20 });
    const user = await db.doc('users/analytics-user').get();
    expect(user.get('analytics')).toMatchObject({ firstOpenedAt: now, healthConnectStartedAt: now + 2, assistantConnectedAt: now + 4, activationProvider: 'claude' });
    // 4 app opens, the Health connect start and the sync.
    expect((await db.collection('productEvents').where('uid', '==', 'analytics-user').get()).size).toBe(6);
    await rebuildAnalyticsRollups(db, now + 10, 1);
    const rollup = (await db.doc('analyticsRollups/2026-09-01').get()).data()!;
    expect(rollup).toMatchObject({ cohort: { steps: { first_opened: 1, health_connect_started: 1 } }, reliability: { syncAttempts: 1, syncSuccesses: 1 } });
    expect(JSON.stringify(rollup)).not.toContain('analytics-user');
  });

  it('dedupes queued events, backdates them by their queue delay and trusts the verified Apple sign-in', async () => {
    const now = Date.UTC(2026, 11, 1, 12);
    const eventId = '6f1c2d3e-0000-4000-8000-000000000001';
    const queued = { name: 'sync_finished', outcome: 'offline', durationMs: 5, uploadedBatches: 0, pendingBatches: 3, eventId, queuedMs: 3_600_000, channel: 'appstore' };
    expect(await recordProductEvent(db, 'queue-user', queued, now)).toEqual({ recorded: true });
    expect(await recordProductEvent(db, 'queue-user', queued, now + 5_000)).toEqual({ recorded: false });
    const events = await db.collection('productEvents').where('uid', '==', 'queue-user').get();
    expect(events.size).toBe(1);
    expect(events.docs[0]!.data()).toMatchObject({ at: now - 3_600_000, pendingBatches: 3, channel: 'appstore' });
    await recordProductEvent(db, 'queue-user', { name: 'app_opened' }, now + 1, { apple: true });
    expect((await db.doc('users/queue-user').get()).get('analytics')).toMatchObject({ channel: 'appstore', appleLinkedAt: now + 1, firstOpenedAt: now + 1 });
    await recordProductEvent(db, 'orphan-install', { name: 'app_opened' }, now);
    await recordProductEvent(db, 'orphan-install', { name: 'account_restored' }, now + 2);
    expect((await db.doc('users/orphan-install').get()).get('analytics.restoredAt')).toBe(now + 2);
  });

  it('keeps recent numbers stable when an account is deleted and removes its id from the day sets', async () => {
    const now = Date.now();
    await registerDevice(db, 'stays', 'UTC');
    await registerDevice(db, 'leaves', 'UTC');
    for (const uid of ['stays', 'leaves']) {
      await recordProductEvent(db, uid, { name: 'app_opened', channel: 'appstore' }, now - 3_600_000, { apple: true });
      await recordProductEvent(db, uid, { name: 'sync_finished', outcome: 'success', durationMs: 10 }, now - 3_000_000);
      await new FirestoreTokens(db).record({ uid, provider: 'claude', tool: 'get_workouts', ok: true, ms: 20, complete: true });
    }
    const before = (await rebuildAnalyticsRollups(db, now + 1_000, 2)).rollups.at(-1)!;
    expect(before.people).toMatchObject({ active1d: 2, syncing7d: 2 });
    expect((await db.collection('analyticsDaySets').where('active', 'array-contains', 'leaves').get()).size).toBe(1);
    await beginDeletion(db, 'leaves');
    expect((await db.doc('users/leaves').get()).get('analytics.archivedAt')).toBeTypeOf('number');
    await purgeUserData({ db, incoming: new DirBlobs(), data: new DirBlobs(), deleteAuthUser: async () => undefined }, 'leaves');
    expect((await db.collection('analyticsDaySets').where('active', 'array-contains', 'leaves').get()).size).toBe(0);
    const after = (await rebuildAnalyticsRollups(db, now + 2_000, 2)).rollups.at(-1)!;
    expect(after.people).toMatchObject({ active1d: 2, syncing7d: 2, deleted: 1 });
    expect(after.usage).toMatchObject({ calls: before.usage.calls, completeCalls: before.usage.completeCalls });
    expect(after.cohort.steps.first_opened).toBe(before.cohort.steps.first_opened);
    // A second deletion attempt does not add the account again.
    await beginDeletion(db, 'leaves');
    expect((await rebuildAnalyticsRollups(db, now + 3_000, 2)).rollups.at(-1)!.people!.deleted).toBe(1);
  });

  it('leaves the operator\'s reinstalls out and keeps everyone else\'s, once the restored account reports itself', async () => {
    const now = Date.now();
    const rebuild = async () => (await rebuildAnalyticsRollups(db, now + 5_000, 2)).rollups.at(-1)!;
    // The operator (internal) and a real person, each with an existing account.
    for (const uid of ['owner', 'person']) {
      await registerDevice(db, uid, 'UTC');
      await recordProductEvent(db, uid, { name: 'app_opened' }, now - 10 * DAY, { apple: true });
    }
    await db.doc('users/owner').update({ 'analytics.internal': true });
    // Each reinstalls twice: once restoring from the first screen (install kept), once during onboarding (install deleted).
    const installs = ['ownerKeptInstall00000001', 'ownerDeletedInstall00001', 'personKeptInstall0000001', 'personDeletedInstall0001'];
    for (const uid of installs) {
      await registerDevice(db, uid, 'UTC');
      await recordProductEvent(db, uid, { name: 'app_opened' }, now - 1_000);
      await recordProductEvent(db, uid, { name: 'account_restored' }, now - 900);
    }
    await beginDeletion(db, 'ownerDeletedInstall00001');
    await beginDeletion(db, 'personDeletedInstall0001');
    expect((await db.collection('analyticsPendingRestores').get()).size).toBe(2);
    expect((await rebuild()).cohort.steps.first_opened).toBe(2); // only the two kept installs, nothing held yet counted
    // The restored accounts report where they came from.
    await recordProductEvent(db, 'owner', { name: 'restore_completed', previousInstall: 'ownerKeptInstall00000001' }, now);
    await recordProductEvent(db, 'owner', { name: 'restore_completed', previousInstall: 'ownerDeletedInstall00001' }, now);
    await recordProductEvent(db, 'person', { name: 'restore_completed', previousInstall: 'personKeptInstall0000001' }, now);
    await recordProductEvent(db, 'person', { name: 'restore_completed', previousInstall: 'personDeletedInstall0001' }, now);
    expect((await db.doc('users/ownerKeptInstall00000001').get()).get('analytics.internal')).toBe(true);
    expect((await db.doc('users/personKeptInstall0000001').get()).get('analytics.internal')).toBeUndefined();
    expect((await db.collection('analyticsPendingRestores').get()).size).toBe(0);
    const day = await rebuild();
    expect(day.cohort.steps.first_opened).toBe(2); // the person's kept install + the person's deleted install
    expect(day.cohort.restored).toBe(2);
    // An unclaimed hold (an older app) is added after a day.
    await registerDevice(db, 'oldAppInstall00000000001', 'UTC');
    await recordProductEvent(db, 'oldAppInstall00000000001', { name: 'app_opened' }, now - 800);
    await recordProductEvent(db, 'oldAppInstall00000000001', { name: 'account_restored' }, now - 700);
    await beginDeletion(db, 'oldAppInstall00000000001');
    expect(await releasePendingRestores(db, now + 2 * DAY)).toBe(1);
    expect((await rebuild()).cohort.steps.first_opened).toBe(3);
    // Nonsense or unrelated ids change nothing.
    expect(await recordProductEvent(db, 'person', { name: 'restore_completed', previousInstall: 'owner' }, now)).toEqual({ recorded: false });
  });

  it('rotates links, revoking the old token', async () => {
    await registerDevice(db, 'u4', 'UTC');
    const a = await createConnectorLink(db, 'u4', 'claude', 'https://x.web.app/');
    const b = await createConnectorLink(db, 'u4', 'claude', 'https://x.web.app');
    const tok = (u: string) => u.split('/mcp/')[1]!;
    expect(a.url).toMatch(/^https:\/\/x\.web\.app\/mcp\/[A-Za-z0-9_-]{43}$/);
    expect((await db.doc(`tokens/${hashToken(tok(a.url))}`).get()).exists).toBe(false);
    expect((await db.doc(`tokens/${hashToken(tok(b.url))}`).get()).data()).toMatchObject({ uid: 'u4', provider: 'claude' });
    await disconnect(db, 'u4', 'claude');
    expect((await db.doc(`tokens/${hashToken(tok(b.url))}`).get()).exists).toBe(false);
    expect((await db.doc('users/u4').get()).get('links.claude')).toBeUndefined();
  });

  it('registers an account that has no user document when a link is created', async () => {
    const { url } = await createConnectorLink(db, 'u-unregistered', 'claude', 'https://x.web.app');
    expect((await db.doc('users/u-unregistered').get()).data()).toMatchObject({ generation: 1, deleting: false });
    expect((await db.doc(`tokens/${hashToken(url.split('/mcp/')[1]!)}`).get()).data()).toMatchObject({ uid: 'u-unregistered', provider: 'claude' });
  });

  it('deletes everything and refuses new links while deleting', async () => {
    await registerDevice(db, 'u5', 'UTC');
    const { url } = await createConnectorLink(db, 'u5', 'chatgpt', 'https://x.web.app');
    await meta.publish({ uid: 'u5', type: 'HR', batchId: 'b1', generation: 1, mutate: (m) => add(m, 'p1') });
    await setRaceGoal(db, 'u5', { raceId: 'chicago-marathon-2026', raceName: 'Chicago Marathon', raceDate: '2026-10-11', goalSeconds: 12_600 });
    await db.collection('accessLog').add({ uid: 'u5', tool: 't' });
    await recordProductEvent(db, 'u5', { name: 'app_opened', appVersion: '1.0.0' });
    await recordProductEvent(db, 'u5', { name: 'device_reported', region: 'DE', osMajor: 18 });
    await beginDeletion(db, 'u5');
    expect((await db.doc(`tokens/${hashToken(url.split('/mcp/')[1]!)}`).get()).exists).toBe(false);
    await expect(createConnectorLink(db, 'u5', 'claude', 'https://x')).rejects.toThrow(/being deleted/);
    const incoming = new DirBlobs();
    const data = new DirBlobs();
    await data.write('data/u5/HR/2024-06/p1.parquet', Buffer.from('x'));
    await data.write('data/u5/ext.polar.workout/c1/2024-06/p1.parquet', Buffer.from('x'));
    await db.doc('users/u5/integrations/polar').set({ provider: 'polar', connVersion: 1 });
    await meta.publish({ uid: 'u5', type: 'ext.polar.workout', batchId: 'x1', generation: 2, connection: { provider: 'polar', connVersion: 1 }, mutate: (m) => add(m, 'x1') });
    await data.write('data/u6/HR/2024-06/p1.parquet', Buffer.from('x'));
    const deleted: string[] = [];
    await purgeUserData({ db, incoming, data, deleteAuthUser: async (u) => void deleted.push(u) }, 'u5');
    expect([...data.paths]).toEqual(['data/u6/HR/2024-06/p1.parquet']);
    expect((await db.doc('users/u5').get()).exists).toBe(false);
    expect((await db.collection('users/u5/types').get()).empty).toBe(true);
    expect((await db.collection('accessLog').where('uid', '==', 'u5').get()).empty).toBe(true);
    expect((await db.collection('productEvents').where('uid', '==', 'u5').get()).empty).toBe(true);
    expect(deleted).toEqual(['u5']);
    expect((await db.doc('users/u5').get()).get('raceGoals')).toBeUndefined();
  });
});

describe('device facts', () => {
  it('keeps only the latest coarse device facts and stores no event row', async () => {
    await registerDevice(db, 'd1', 'UTC');
    expect(await recordProductEvent(db, 'd1', { name: 'device_reported', region: 'DE', osMajor: 18 }, 1000)).toEqual({ recorded: false });
    await recordProductEvent(db, 'd1', { name: 'device_reported', region: 'GB', osMajor: 26 }, 2000);
    expect((await db.doc('users/d1').get()).get('analytics.device')).toEqual({ region: 'uk', osMajor: 26, updatedAt: 2000 });
    expect((await db.collection('productEvents').where('uid', '==', 'd1').get()).empty).toBe(true);
  });
});

describe('setRaceGoal', () => {
  const goal = (raceId: string, goalSeconds: number | null = 12_600) => ({ raceId, raceName: 'Race ' + raceId, raceDate: '2026-10-11', goalSeconds });
  it('stores, updates and clears goals per race, and caps the number of races', async () => {
    await registerDevice(db, 'u9', 'UTC');
    expect(await setRaceGoal(db, 'u9', goal('chicago-marathon-2026'), 1000)).toEqual({ races: 1 });
    expect((await db.doc('users/u9').get()).get('raceGoals')).toEqual({ 'chicago-marathon-2026': { raceName: 'Race chicago-marathon-2026', raceDate: '2026-10-11', goalSeconds: 12_600, updatedAt: 1000 } });
    expect(await setRaceGoal(db, 'u9', goal('chicago-marathon-2026', 11_000), 2000)).toEqual({ races: 1 });
    expect((await db.doc('users/u9').get()).get('raceGoals.chicago-marathon-2026.goalSeconds')).toBe(11_000);
    for (let i = 1; i < 10; i++) await setRaceGoal(db, 'u9', goal(`r${i}`));
    await expect(setRaceGoal(db, 'u9', goal('one-too-many'))).rejects.toThrow(/At most 10/);
    expect(await setRaceGoal(db, 'u9', goal('r1', 15_000))).toEqual({ races: 10 });
    expect(await setRaceGoal(db, 'u9', goal('r1', null))).toEqual({ races: 9 });
    expect(await setRaceGoal(db, 'u9', goal('never-set', null))).toEqual({ races: 9 });
    expect(Object.keys((await db.doc('users/u9').get()).get('raceGoals'))).not.toContain('r1');
    await expect(setRaceGoal(db, 'u9', { ...goal('x'), goalSeconds: 5 })).rejects.toThrow(/goalSeconds/);
    await expect(setRaceGoal(db, 'nobody', goal('x'))).rejects.toThrow(/Register the device/);
    await beginDeletion(db, 'u9');
    await expect(setRaceGoal(db, 'u9', goal('x'))).rejects.toThrow(/being deleted/);
  });
});

describe('setCategories', () => {
  it('stores the choice (core is always on) and deletes the data of a category that was switched off', async () => {
    await registerDevice(db, 'u8', 'UTC');
    const data = new DirBlobs();
    const deps = { meta, data };
    // Every group starts on, so choosing two switches the other defaults off (and deletes their data, none yet).
    expect(await setCategories(db, deps, 'u8', ['cycle', 'nutrition'])).toEqual({ categories: ['core', 'cycle', 'nutrition'], removed: ['profile'] });
    await meta.publish({ uid: 'u8', type: '_daily_cycle', batchId: 'g1', generation: 1, mutate: (m) => add(m, 'data/u8/_daily_cycle/2024-06/g1.parquet') });
    await meta.publish({ uid: 'u8', type: '_events_nutrition', batchId: 'n1', generation: 1, mutate: (m) => add(m, 'data/u8/_events_nutrition/2024-06/n1.parquet') });
    await data.write('data/u8/_daily_cycle/2024-06/g1.parquet', Buffer.from('x'));
    await data.write('data/u8/_events_nutrition/2024-06/n1.parquet', Buffer.from('x'));
    const out = await setCategories(db, deps, 'u8', ['nutrition']);
    expect(out).toEqual({ categories: ['core', 'nutrition'], removed: ['cycle'] });
    expect([...data.paths]).toEqual(['data/u8/_events_nutrition/2024-06/n1.parquet']);
    expect(await meta.getManifest('u8', '_daily_cycle')).toBeNull();
    expect(await meta.getManifest('u8', '_events_nutrition')).not.toBeNull();
    expect((await db.doc('users/u8').get()).get('categories')).toEqual(['core', 'nutrition']);
    await expect(setCategories(db, deps, 'u8', ['bogus'])).rejects.toThrow(/categories must be/);
    await expect(setCategories(db, deps, 'nobody', [])).rejects.toThrow(/Register the device/);
  });
});

describe('sweepDeletions', () => {
  it('finishes accounts stuck in deleting and leaves others alone', async () => {
    await registerDevice(db, 'stuck1', 'UTC');
    await registerDevice(db, 'stuck2', 'UTC');
    await registerDevice(db, 'healthy', 'UTC');
    await beginDeletion(db, 'stuck1');
    await beginDeletion(db, 'stuck2');
    const incoming = new DirBlobs();
    const data = new DirBlobs();
    await data.write('data/stuck1/HR/2024-06/p1.parquet', Buffer.from('x'));
    await data.write('data/healthy/HR/2024-06/p1.parquet', Buffer.from('x'));
    const deleted: string[] = [];
    const res = await sweepDeletions({ db, incoming, data, deleteAuthUser: async (u) => void deleted.push(u) });
    expect(res).toEqual({ purged: 2, failed: 0 });
    expect(deleted.sort()).toEqual(['stuck1', 'stuck2']);
    expect((await db.doc('users/stuck1').get()).exists).toBe(false);
    expect((await db.doc('users/healthy').get()).exists).toBe(true);
    expect([...data.paths]).toEqual(['data/healthy/HR/2024-06/p1.parquet']);
    // Nothing left to do on the next run.
    expect(await sweepDeletions({ db, incoming, data, deleteAuthUser: async () => undefined })).toEqual({ purged: 0, failed: 0 });
  });

  it('keeps going when one account cannot be purged', async () => {
    await registerDevice(db, 'bad1', 'UTC');
    await registerDevice(db, 'good1', 'UTC');
    await beginDeletion(db, 'bad1');
    await beginDeletion(db, 'good1');
    const res = await sweepDeletions({
      db, incoming: new DirBlobs(), data: new DirBlobs(),
      deleteAuthUser: async (u) => { if (u === 'bad1') throw Object.assign(new Error('boom'), { code: 'auth/internal-error' }); },
    });
    expect(res).toEqual({ purged: 1, failed: 1 });
    expect((await db.doc('users/good1').get()).exists).toBe(false);
  });
});

describe('getStatus', () => {
  it('reports set-up providers and synced history from server state', async () => {
    const { getStatus } = await import('../../src/account.js');
    expect((await getStatus(db, 'nobody')).registered).toBe(false);
    await registerDevice(db, 'u7', 'UTC');
    await db.doc('users/u7').update({ 'connections.claude': { setUpAt: 1, lastUsedAt: 1 }, lastVisibleAt: 5 });
    await db.doc('users/u7/types/HR').set({ coverage: { caughtUp: true, earliest: 100 } });
    await db.doc('users/u7/types/Steps').set({ coverage: { caughtUp: false, earliest: 50 } });
    expect(await getStatus(db, 'u7')).toEqual({ registered: true, deleting: false, setUp: { claude: true, chatgpt: false, gemini: false, antigravity: false, muse: false, perplexity: false, grok: false, manus: false, notion: false, codex: false, claudecode: false, cursor: false, geminicli: false, openclaw: false, hermes: false, devagent: false }, lastVisibleAt: 5, historySyncedBackTo: 100, typesWithData: 2, categories: DEFAULT_CATEGORIES, insights: { on: false, offered: false, askAgain: false } });
  });
});

describe('setInsightsConsent', () => {
  const notice = INSIGHTS_NOTICE_VERSIONS[0];
  const consents = async (uid: string) => (await db.collection(`users/${uid}/consents`).orderBy('at').get()).docs.map((d) => d.get('answer'));

  it('records yes, keeps one label, and deletes the profile when turned off', async () => {
    await db.doc('users/ins1').set({ createdAt: 1 });
    expect(await setInsightsConsent(db, 'ins1', { answer: 'yes', noticeVersion: notice, appVersion: '1.5.0' }, { offered: true, now: 10 })).toEqual({ on: true });
    const label = (await db.doc('users/ins1').get()).get('insights.label');
    expect(label).toMatch(/^[0-9a-f]{10}$/);
    await db.doc('users/ins1/insights/profile').set({ builtAt: 11 });
    expect(await setInsightsConsent(db, 'ins1', { answer: 'off' }, { offered: true, now: 20 })).toEqual({ on: false });
    expect((await db.doc('users/ins1/insights/profile').get()).exists).toBe(false);
    expect((await db.doc('users/ins1').get()).get('insights')).toMatchObject({ on: false, withdrawnAt: 20, label });
    await setInsightsConsent(db, 'ins1', { answer: 'yes', noticeVersion: notice }, { offered: true, now: 30 });
    const after = (await db.doc('users/ins1').get()).get('insights');
    expect(after.label).toBe(label);
    expect(after.withdrawnAt).toBeUndefined();
    expect(await consents('ins1')).toEqual(['yes', 'off', 'yes']);
  });

  it('counts "not now", ignores it once on, and refuses yes while the feature is off', async () => {
    await db.doc('users/ins2').set({ createdAt: 1 });
    await setInsightsConsent(db, 'ins2', { answer: 'not_now' }, { offered: true, now: 10 });
    expect((await db.doc('users/ins2').get()).get('insights')).toMatchObject({ on: false, declines: 1, declinedAt: 10 });
    await expect(setInsightsConsent(db, 'ins2', { answer: 'yes', noticeVersion: notice }, { offered: false })).rejects.toThrow(/not available/);
    await setInsightsConsent(db, 'ins2', { answer: 'yes', noticeVersion: notice }, { offered: true, now: 20 });
    expect(await setInsightsConsent(db, 'ins2', { answer: 'not_now' }, { offered: true, now: 30 })).toEqual({ on: true });
    expect(await setInsightsConsent(db, 'ins2', { answer: 'off' }, { offered: false, now: 40 })).toEqual({ on: false });
  });

  it('refuses unregistered and deleting accounts', async () => {
    await expect(setInsightsConsent(db, 'ins-none', { answer: 'off' }, { offered: true })).rejects.toThrow(/Register/);
    await db.doc('users/ins3').set({ createdAt: 1, deleting: true });
    await expect(setInsightsConsent(db, 'ins3', { answer: 'off' }, { offered: true })).rejects.toThrow(/being deleted/);
  });

  it('is removed with the account', async () => {
    await db.doc('users/ins4').set({ createdAt: 1 });
    await setInsightsConsent(db, 'ins4', { answer: 'yes', noticeVersion: notice }, { offered: true });
    await db.doc('users/ins4/insights/profile').set({ builtAt: 1 });
    await db.doc('users/ins4').update({ deleting: true });
    await purgeUserData({ db, incoming: new DirBlobs(), data: new DirBlobs(), deleteAuthUser: async () => undefined }, 'ins4');
    expect((await db.collection('users/ins4/consents').get()).empty).toBe(true);
    expect((await db.collection('users/ins4/insights').get()).empty).toBe(true);
  });
});

describe('buildInsightsProfiles', () => {
  const notice = INSIGHTS_NOTICE_VERSIONS[0];
  const fakeBuild = async (q: { uid: string }, label: string) => ({ label, uidSeen: q.uid.length > 0 }) as never;

  it('writes profiles only for consenting, non-internal, non-deleting people', async () => {
    for (const uid of ['job-yes', 'job-no', 'synthetic-job', 'job-del']) await db.doc(`users/${uid}`).set({ createdAt: 1, connections: {} });
    for (const uid of ['job-yes', 'synthetic-job', 'job-del']) await setInsightsConsent(db, uid, { answer: 'yes', noticeVersion: notice }, { offered: true });
    await db.doc('users/job-del').update({ deleting: true });
    const r = await buildInsightsProfiles({ db, meta: new FirestoreMeta(db), data: new DirBlobs() }, Date.now(), fakeBuild);
    expect(r.written).toBeGreaterThanOrEqual(1);
    expect((await db.doc('users/job-yes/insights/profile').get()).get('label')).toBe((await db.doc('users/job-yes').get()).get('insights.label'));
    for (const uid of ['job-no', 'synthetic-job', 'job-del']) expect((await db.doc(`users/${uid}/insights/profile`).get()).exists).toBe(false);
  });

  it('does not write a profile back when consent is turned off during the run', async () => {
    await db.doc('users/job-race').set({ createdAt: 1, connections: {} });
    await setInsightsConsent(db, 'job-race', { answer: 'yes', noticeVersion: notice }, { offered: true });
    const turnOffMidway = async (q: { uid: string }, label: string) => {
      if (q.uid === 'job-race') await setInsightsConsent(db, 'job-race', { answer: 'off' }, { offered: true });
      return { label } as never;
    };
    await buildInsightsProfiles({ db, meta: new FirestoreMeta(db), data: new DirBlobs() }, Date.now(), turnOffMidway);
    expect((await db.doc('users/job-race/insights/profile').get()).exists).toBe(false);
  });
});

describe('profile built right after a yes', () => {
  const notice = INSIGHTS_NOTICE_VERSIONS[0];
  /** Runs each queued task in-process (as Cloud Tasks would), with no wait for the delayed one. */
  const runNow = (fn: (uid: string) => Promise<unknown>) => {
    const ran: string[] = [];
    const enqueue: Enqueue = async (data, opts) => { ran.push(opts.id); await fn(data.uid); };
    return { ran, enqueue };
  };

  it('gives a fresh yes person on the synthetic dataset a profile without the daily job', async () => {
    const s = await startSynthetic();
    try {
      const uid = s.env.uid;
      const profileDeps = { db, meta: s.env.meta, data: s.env.data };
      await db.doc(`users/${uid}`).set({ createdAt: 1, tz: 'Europe/Berlin', connections: {} });
      const asOf = Date.parse('2024-12-30T12:00:00Z');
      const q = runNow((u) => buildInsightsProfileFor(profileDeps, u, asOf));
      const before = await db.doc(`users/${uid}/insights/profile`).get();
      expect(before.exists).toBe(false);
      const answer = { answer: 'yes', noticeVersion: notice };
      expect(await consentThenQueue(answer, (now) => setInsightsConsent(db, uid, answer, { offered: true, now }), q.enqueue, uid)).toEqual({ on: true });
      expect(q.ran).toHaveLength(2);
      const label = (await db.doc(`users/${uid}`).get()).get('insights.label') as string;
      const detail = await userDetail(db, label);
      const p = detail.profile as { label: string; asOf: string; training: { last52Weeks: { sport: string; sessions: number }[]; runningWeekly: { km: number | null }[] }; health: { steps: { last28d: { value: number | null } } } } | null;
      expect(p).not.toBeNull();
      expect(p!.label).toBe(label);
      expect(p!.asOf).toBe('2024-12-30');
      expect(p!.training.last52Weeks.find((x) => x.sport === 'Running')?.sessions).toBeGreaterThan(40);
      expect(p!.training.runningWeekly.some((w) => w.km !== null)).toBe(true);
      expect(p!.health.steps.last28d.value).not.toBeNull();
      expect(detail.notes.join(' ')).toMatch(/Rebuilt daily/);
    } finally {
      await s.close();
    }
  });

  it('a build that fails leaves the yes recorded, and the daily job then builds the profile', async () => {
    await db.doc('users/oc-fail').set({ createdAt: 1, connections: {} });
    const failing = async () => { throw new Error('storage unavailable'); };
    const q = runNow((u) => buildInsightsProfileFor({ db, meta: new FirestoreMeta(db), data: new DirBlobs() }, u, Date.now(), failing));
    const answer = { answer: 'yes', noticeVersion: notice };
    expect(await consentThenQueue(answer, (now) => setInsightsConsent(db, 'oc-fail', answer, { offered: true, now }), q.enqueue, 'oc-fail')).toEqual({ on: true });
    expect((await db.doc('users/oc-fail').get()).get('insights.on')).toBe(true);
    expect((await db.collection('users/oc-fail/consents').get()).docs.map((d) => d.get('answer'))).toEqual(['yes']);
    expect((await db.doc('users/oc-fail/insights/profile').get()).exists).toBe(false);
    expect(await buildInsightsProfileFor({ db, meta: new FirestoreMeta(db), data: new DirBlobs() }, 'oc-fail', Date.now(), failing)).toBe('failed');
    const fakeBuild = async (_q: unknown, label: string) => ({ label }) as never;
    await buildInsightsProfiles({ db, meta: new FirestoreMeta(db), data: new DirBlobs() }, Date.now(), fakeBuild);
    expect((await db.doc('users/oc-fail/insights/profile').get()).exists).toBe(true);
  });

  it('a queue that throws leaves the yes recorded', async () => {
    await db.doc('users/oc-q').set({ createdAt: 1, connections: {} });
    const answer = { answer: 'yes', noticeVersion: notice };
    const broken: Enqueue = async () => { throw new Error('queue down'); };
    expect(await consentThenQueue(answer, (now) => setInsightsConsent(db, 'oc-q', answer, { offered: true, now }), broken, 'oc-q')).toEqual({ on: true });
    expect((await db.doc('users/oc-q').get()).get('insights.on')).toBe(true);
  });

  it('builds nothing for someone without a yes, who turned it off, or an internal account; running twice is harmless', async () => {
    const fakeBuild = async (_q: unknown, label: string) => ({ label, n: Math.random() }) as never;
    const d = { db, meta: new FirestoreMeta(db), data: new DirBlobs() };
    await db.doc('users/oc-no').set({ createdAt: 1, connections: {} });
    expect(await buildInsightsProfileFor(d, 'oc-no', Date.now(), fakeBuild)).toBe('skipped');
    expect(await buildInsightsProfileFor(d, 'oc-missing', Date.now(), fakeBuild)).toBe('skipped');
    await db.doc('users/synthetic-oc').set({ createdAt: 1, connections: {} });
    await setInsightsConsent(db, 'synthetic-oc', { answer: 'yes', noticeVersion: notice }, { offered: true });
    expect(await buildInsightsProfileFor(d, 'synthetic-oc', Date.now(), fakeBuild)).toBe('skipped');
    await db.doc('users/oc-off').set({ createdAt: 1, connections: {} });
    await setInsightsConsent(db, 'oc-off', { answer: 'yes', noticeVersion: notice }, { offered: true });
    expect(await buildInsightsProfileFor(d, 'oc-off', Date.now(), fakeBuild)).toBe('written');
    expect(await buildInsightsProfileFor(d, 'oc-off', Date.now(), fakeBuild)).toBe('written');
    expect((await db.collection('users/oc-off/insights').get()).size).toBe(1);
    await setInsightsConsent(db, 'oc-off', { answer: 'off' }, { offered: true });
    expect(await buildInsightsProfileFor(d, 'oc-off', Date.now(), fakeBuild)).toBe('skipped');
    for (const uid of ['oc-no', 'oc-missing', 'synthetic-oc', 'oc-off']) expect((await db.doc(`users/${uid}/insights/profile`).get()).exists).toBe(false);
  });
});

describe('owner insights tools', () => {
  const notice = INSIGHTS_NOTICE_VERSIONS[0];
  it('lists and shows only consenting people by label, records access, and never returns account IDs', async () => {
    await db.doc('users/own-yes').set({ createdAt: 1, connections: { chatgpt: { setUpAt: 1, lastUsedAt: 2 } } });
    await db.doc('users/own-no').set({ createdAt: 1, connections: {} });
    await setInsightsConsent(db, 'own-yes', { answer: 'yes', noticeVersion: notice }, { offered: true });
    const label = (await db.doc('users/own-yes').get()).get('insights.label') as string;
    await db.doc('users/own-yes/insights/profile').set({ label, builtAt: 1, about: { age: 30, sex: 'female', heightCm: 170 },
      training: { weeks: [{ week: '2026-11-30', sports: [{ sport: 'Running', sessions: 3, km: 25, hours: 2.5 }] }], last52Weeks: [{ sport: 'Running', sessions: 100, km: 900, hours: 90 }], runningWeekly: [{ week: '2026-11-30', km: 25, paceMinPerKm: 5.5, avgHr: 150 }] },
      sources: { apps: [{ name: 'Strava', count: 3 }], devices: [{ name: 'Watch', count: 3 }] },
      usage: { lastActiveAt: Date.now(), questionsPerWeek: [{ week: '2026-11-30', count: 4 }] } });
    const list = await userList(db, { sport: 'run' });
    const mine = list.people.find((p) => p.label === label)!;
    expect(mine).toMatchObject({ age: 30, sex: 'female', topSport: 'Running', weeklyTrainingHours: 2.5, assistants: ['chatgpt'] });
    expect(JSON.stringify(list)).not.toContain('own-yes');
    const detail = await userDetail(db, label);
    expect((detail.profile as { about: { age: number } }).about.age).toBe(30);
    expect(JSON.stringify(detail)).not.toContain('own-yes');
    await expect(userDetail(db, 'ffffffffff')).rejects.toThrow(/No one/);
    const access = await db.collection('analyticsAccess').where('tool', '==', 'user_detail').get();
    expect(access.docs.some((d) => (d.get('labels') as string[]).includes(label) && d.get('expireAt'))).toBe(true);
    const overview = await audienceOverview(db);
    expect(overview.consent.yes).toBeGreaterThanOrEqual(1);
    expect(overview.peoplePerSport.Running).toBeGreaterThanOrEqual(1);
    await setInsightsConsent(db, 'own-yes', { answer: 'off' }, { offered: true });
    await expect(userDetail(db, label)).rejects.toThrow(/No one/);
  });
});

describe('push notifications', () => {
  const token = (n: string) => `${n}${'t'.repeat(40)}`;
  const sender = () => {
    const sent: { token: string; type: string }[] = [];
    return { sent, send: async (t: string, m: { type: string }) => { sent.push({ token: t, type: m.type }); return t.startsWith('gone') ? 'invalid' as const : 'ok' as const; } };
  };

  it('saves settings, records the news opt-in and removes the token on request', async () => {
    await db.doc('users/push1').set({ createdAt: 1, connections: {} });
    await setPushSettings(db, 'push1', { token: token('a'), sync: true, workout: true, news: true }, 10);
    expect((await db.doc('users/push1').get()).get('push')).toMatchObject({ token: token('a'), sync: true, workout: true, news: true, newsOptInAt: 10 });
    await setPushSettings(db, 'push1', { token: null, sync: false, workout: false, news: false }, 20);
    expect((await db.doc('users/push1').get()).get('push.token')).toBeUndefined();
    await expect(setPushSettings(db, 'push-none', { sync: true, workout: true, news: false })).rejects.toThrow(/Register/);
  });

  it('alerts only stale, connected, opted-in people, once a week, and forgets dead tokens', async () => {
    const now = Date.UTC(2026, 11, 7);
    const day = 86_400_000;
    const conn = { chatgpt: { setUpAt: 1, lastUsedAt: 1 } };
    await db.doc('users/sa-stale').set({ createdAt: 1, connections: conn, lastVisibleAt: now - 4 * day, push: { token: token('s'), sync: true, workout: false, news: false, updatedAt: 1 } });
    await db.doc('users/sa-fresh').set({ createdAt: 1, connections: conn, lastVisibleAt: now - day, push: { token: token('f'), sync: true, workout: false, news: false, updatedAt: 1 } });
    await db.doc('users/sa-off').set({ createdAt: 1, connections: conn, lastVisibleAt: now - 9 * day, push: { token: token('o'), sync: false, workout: false, news: true, updatedAt: 1 } });
    await db.doc('users/sa-noconn').set({ createdAt: 1, connections: {}, lastVisibleAt: now - 9 * day, push: { token: token('n'), sync: true, workout: false, news: false, updatedAt: 1 } });
    await db.doc('users/sa-gone').set({ createdAt: 1, connections: conn, lastVisibleAt: now - 9 * day, push: { token: `gone${'t'.repeat(40)}`, sync: true, workout: false, news: false, updatedAt: 1 } });
    const s = sender();
    await syncStoppedAlerts(db, s, now);
    expect(s.sent.map((x) => x.token).sort()).toEqual([`gone${'t'.repeat(40)}`, token('s')]);
    expect((await db.doc('users/sa-gone').get()).get('push.token')).toBeUndefined();
    const again = sender();
    await syncStoppedAlerts(db, again, now + day);
    expect(again.sent).toEqual([]);
    const later = sender();
    await syncStoppedAlerts(db, later, now + 8 * day);
    // A week later both the first person (cooldown over) and the once-fresh one (now 9 days stale) are alerted.
    expect(later.sent.map((x) => x.token).sort()).toEqual([token('f'), token('s')]);
  });

  it('sends news only to people who opted in to news; dry run sends nothing', async () => {
    await db.doc('users/news-yes').set({ createdAt: 1, connections: {}, push: { token: token('y'), sync: false, workout: false, news: true, updatedAt: 1 } });
    await db.doc('users/news-no').set({ createdAt: 1, connections: {}, push: { token: token('x'), sync: true, workout: true, news: false, updatedAt: 1 } });
    const dry = sender();
    const counted = await sendNews(db, dry, { title: 'New in KROK', body: 'Something new.' }, { dryRun: true });
    expect(dry.sent).toEqual([]);
    expect(counted.recipients).toBeGreaterThanOrEqual(1);
    const real = sender();
    await sendNews(db, real, { title: 'New in KROK', body: 'Something new.' }, { dryRun: false });
    expect(real.sent.map((x) => x.token)).toContain(token('y'));
    expect(real.sent.map((x) => x.token)).not.toContain(token('x'));
  });
});

describe('Final Surge plan store on real Firestore', () => {
  const plan = (key: string, date: string) => ({ key, date, listHash: 'h', rowJson: '{}', stepsJson: null, firstSeenAt: 1, updatedAt: 1, history: [] });

  it('guards sync writes against disconnect, reconnect and deletion, and account deletion removes everything', async () => {
    const { FirestorePlanStore } = await import('../../src/finalsurge/store.js');
    const store = new FirestorePlanStore(db);
    await registerDevice(db, 'fs1', 'UTC');
    const first = await store.connect('fs1', { login: 'ct', session: null, shareWithAI: false }, 1);
    expect(first).not.toBeNull();
    expect(await store.writePlanned(first!.guard, [plan('A', '2026-12-09'), plan('B', '2026-12-10')], [])).toBe(true);
    expect((await store.listPlanned('fs1', '2026-12-10', '2026-12-31')).map((p) => p.key)).toEqual(['B']);
    expect(await store.dueConnections(Date.now(), 10)).toEqual(['fs1']);

    // A lease blocks a second run; release makes it due again.
    const leased = await store.lease('fs1', 100, 60_000);
    expect(leased).not.toBeNull();
    expect(await store.lease('fs1', 200, 60_000)).toBeNull();

    // Reconnecting replaces the connection: old plans go, the old sync's writes are refused.
    const second = await store.connect('fs1', { login: 'ct2', session: null, shareWithAI: false }, 2);
    expect(await store.listPlanned('fs1')).toEqual([]);
    expect(await store.writePlanned(first!.guard, [plan('C', '2026-12-11')], [])).toBe(false);
    expect(await store.update(first!.guard, { status: 'ok' })).toBe(false);
    expect(await store.writePlanned(second!.guard, [plan('D', '2026-12-12')], [])).toBe(true);

    // Deletion started: writes refused, then the purge removes the connection and the plans.
    await beginDeletion(db, 'fs1');
    expect(await store.writePlanned(second!.guard, [plan('E', '2026-12-13')], [])).toBe(false);
    await purgeUserData({ db, incoming: new DirBlobs(), data: new DirBlobs(), deleteAuthUser: async () => undefined }, 'fs1');
    expect((await db.doc('users/fs1/integrations/finalsurge').get()).exists).toBe(false);
    expect((await db.collection('users/fs1/plannedWorkouts').get()).size).toBe(0);
  });

  it('disconnect removes the login and every plan', async () => {
    const { FirestorePlanStore } = await import('../../src/finalsurge/store.js');
    const store = new FirestorePlanStore(db);
    await registerDevice(db, 'fs2', 'UTC');
    const c = await store.connect('fs2', { login: 'ct', session: 'st', shareWithAI: true }, 1);
    await store.writePlanned(c!.guard, Array.from({ length: 450 }, (_, i) => plan(`K${i}`, '2026-12-09')), []);
    await store.disconnect('fs2');
    expect(await store.getConnection('fs2')).toBeNull();
    expect((await db.collection('users/fs2/plannedWorkouts').get()).size).toBe(0);
    expect(await store.connect('nobody', { login: 'ct', session: null, shareWithAI: false }, 1)).toBeNull();
  });
});

describe('Intervals.icu store on real Firestore', () => {
  const plan = (key: string, date: string, provider?: 'intervals') => ({ key, date, listHash: 'h', rowJson: '{}', stepsJson: null, firstSeenAt: 1, updatedAt: 1, history: [], ...(provider ? { provider } : {}) });

  it('keeps each service\'s plans apart, guards writes, and uses sign-in attempts once', async () => {
    const { FirestorePlanStore } = await import('../../src/finalsurge/store.js');
    const { FirestoreIntervalsStore } = await import('../../src/intervals/store.js');
    const fs = new FirestorePlanStore(db), icu = new FirestoreIntervalsStore(db);
    await registerDevice(db, 'icu1', 'UTC');
    const f = await fs.connect('icu1', { login: 'ct', session: null, shareWithAI: true }, 1);
    await fs.writePlanned(f!.guard, [plan('FS1', '2026-12-10')], []);
    const c = await icu.connect('icu1', { token: 'ct', athleteId: 'i1', scope: ['CALENDAR:READ'] }, 1);
    expect(await icu.writePlanned(c!.guard, [plan('icu-i1-1', '2026-12-10', 'intervals')])).toBe(true);
    expect((await icu.listPlanned('icu1')).map((p) => p.key)).toEqual(['icu-i1-1']);
    expect(await icu.dueConnections(Date.now(), 10)).toEqual(['icu1']);
    expect(await fs.dueConnections(Date.now(), 10)).toEqual(['icu1']);

    // Final Surge reconnect and disconnect leave Intervals.icu plans alone.
    await fs.connect('icu1', { login: 'ct2', session: null, shareWithAI: true }, 2);
    await fs.disconnect('icu1');
    expect((await db.collection('users/icu1/plannedWorkouts').get()).docs.map((d) => d.id)).toEqual(['icu-i1-1']);

    // Same athlete again: plans kept. Another athlete: the old athlete's plans go. Old guards are refused.
    const c2 = await icu.connect('icu1', { token: 'ct2', athleteId: 'i1', scope: ['CALENDAR:READ'] }, 3);
    expect((await icu.listPlanned('icu1')).length).toBe(1);
    expect(await icu.writePlanned(c!.guard, [plan('icu-i1-2', '2026-12-11', 'intervals')])).toBe(false);
    await icu.connect('icu1', { token: 'ct3', athleteId: 'i2', scope: ['CALENDAR:READ'] }, 4);
    expect(await icu.listPlanned('icu1')).toEqual([]);
    expect(await icu.update(c2!.guard, { status: 'ok' })).toBe(false);

    // Disconnect: hidden at once, plans deleted, removed after the revoke.
    const l = await icu.lease('icu1', 10, 1);
    expect(await icu.beginDisconnect('icu1', 20)).toBe(true);
    expect((await icu.getConnection('icu1'))!.status).toBe('disconnecting');
    await icu.finishDisconnect('icu1', l!.guard.connVersion);
    expect(await icu.getConnection('icu1')).not.toBeNull();
    await icu.finishDisconnect('icu1', (await icu.getConnection('icu1'))!.connVersion);
    expect(await icu.getConnection('icu1')).toBeNull();

    // Attempts: single use, expiry respected.
    await icu.createAttempt('h1', { uid: 'icu1', verifier: 'v', createdAt: 0, expiresAt: 1000, status: 'pending', error: null });
    expect(await icu.takeAttempt('h1', 2000)).toBeNull();
    await icu.createAttempt('h2', { uid: 'icu1', verifier: 'v', createdAt: 0, expiresAt: 1000, status: 'pending', error: null });
    expect(await icu.takeAttempt('h2', 500)).toMatchObject({ uid: 'icu1', verifier: 'v' });
    expect(await icu.takeAttempt('h2', 500)).toBeNull();
    await icu.finishAttempt('h2', 'ok', null);
    expect(await icu.getAttempt('h2')).toMatchObject({ status: 'ok', verifier: '' });
  });
});

describe('Android demand test', () => {
  it('records one outcome per connection attempt, keeps emails apart and reports only counts', async () => {
    const now = Date.UTC(2026, 11, 10, 12);
    const demand = new DemandStore(db, () => now);
    const request = generateToken(), other = generateToken(), unknown = generateToken();
    await db.doc(`oauthRequests/${hashToken(request)}`).set({ provider: 'chatgpt', expires: now + 60_000 });
    await db.doc(`oauthRequests/${hashToken(other)}`).set({ provider: 'claude', expires: now + 60_000 });
    const desktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', android = 'Mozilla/5.0 (Linux; Android 15)';
    expect(await demand.attemptEvent(unknown, 'view', undefined, desktop)).toBe(false);
    await demand.attemptEvent(request, 'view', undefined, android);
    await demand.attemptEvent(request, 'choice', 'iphone', desktop);
    await demand.attemptEvent(request, 'choice', 'nonsense', desktop);
    await demand.signUp({ email: 'runner@example.com', surface: 'connect', request, source: 'samsung' });
    await demand.signUp({ email: 'runner@example.com', surface: 'android_page', source: 'garmin' });
    await demand.signUp({ email: 'walker@example.com', surface: 'android_page', source: 'garmin' });
    await demand.attemptEvent(other, 'view', undefined, desktop);
    await demand.markConnected(other);
    await demand.markConnected(unknown);
    await demand.countStoreLink('connect_qr');
    await demand.countStoreLink('connect_qr');
    await demand.countStoreLink('<script>');
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';
    expect(await demand.countPage('home', iphone)).toBe(true);
    await demand.countPage('home', iphone);
    await demand.countPage('setup', desktop);
    expect(await demand.countPage('admin', desktop)).toBe(false);
    expect(await demand.countCopy('claude_url')).toBe(true);
    expect(await demand.countCopy('other')).toBe(false);

    const attempt = (await db.doc(`demandAttempts/${hashToken(request)}`).get()).data()!;
    expect(attempt).toMatchObject({ assistant: 'chatgpt', device: 'android', choice: 'android', source: 'samsung', signedUp: true });
    expect(JSON.stringify(attempt)).not.toMatch(/@|Mozilla/);
    const entry = (await db.doc(`androidWaitlist/${emailKey('runner@example.com')}`).get()).data()!;
    expect(entry).toMatchObject({ email: 'runner@example.com', surface: 'connect', assistant: 'chatgpt', consentVersion: '2026-12-10' });
    expect(entry.source).toBeUndefined();
    expect(entry.expireAt.toMillis()).toBe(now + 365 * DAY);
    expect((await db.doc(`demandAttempts/${hashToken(unknown)}`).get()).exists).toBe(false);

    const r = await androidDemand(db, '2026-12-01', '2026-12-31');
    expect(r.connect_page.attempts).toBe(2);
    expect(r.connect_page.by_assistant).toEqual({ chatgpt: 1, claude: 1 });
    expect(r.connect_page.outcomes).toMatchObject({ chose_android: 1, android_email_left: 1, connected_existing_user: 1 });
    expect(r.android_list).toMatchObject({ new_emails_in_period: 2, emails_on_list_now: 2, what_records_their_workouts: { samsung: 1, garmin: 1 } });
    expect(r.app_store_redirects).toEqual({ connect_qr: 2, other: 1 });
    expect(r.website.page_visits.home).toEqual({ total: 2, iphone: 2, android: 0, computer: 0 });
    expect(r.website.page_visits.setup?.computer).toBe(1);
    expect(r.website.claude_url_copies).toBe(1);
    const day = (await db.doc('demandDaily/2026-12-10').get()).data()!;
    expect(JSON.stringify(day)).not.toMatch(/Mozilla|admin/);
    expect(JSON.stringify(r)).not.toMatch(/example\.com/);
  });
});

describe('feedback', () => {
  const accessCalls = async (uid: string, days: number[], now: number) => {
    for (const d of days) await db.collection('accessLog').add({ uid, ok: true, at: now - d * DAY, tool: 'get_workouts', provider: 'chatgpt' });
  };

  it('shows the top-user card only to people active on 3+ days in 14, until they answer or say not now twice', async () => {
    const { topUserAsk, snoozeTopUserAsk, sendFeedback } = await import('../../src/feedback/feedback.js');
    const now = Date.UTC(2026, 11, 10, 18);
    await registerDevice(db, 'top', 'UTC');
    await registerDevice(db, 'casual', 'UTC');
    await accessCalls('top', [0, 4, 9], now);
    await accessCalls('casual', [0, 0.01, 20], now);
    // Active enough, but the account is only 5 days old: not yet.
    await db.collection('users').doc('top').update({ createdAt: now - 5 * DAY });
    expect(await topUserAsk(db, 'top', now)).toBe(false);
    await db.collection('users').doc('top').update({ createdAt: now - 7 * DAY });
    await db.collection('users').doc('casual').update({ createdAt: now - 30 * DAY });
    expect(await topUserAsk(db, 'top', now)).toBe(true);
    expect(await topUserAsk(db, 'casual', now)).toBe(false);
    await snoozeTopUserAsk(db, 'top', now);
    expect(await topUserAsk(db, 'top', now + DAY)).toBe(false);
    expect(await topUserAsk(db, 'top', now + 15 * DAY)).toBe(false); // the calls are older than 14 days by then
    await accessCalls('top', [0, 1, 2].map((d) => d - 15), now);
    expect(await topUserAsk(db, 'top', now + 15 * DAY)).toBe(true);
    await sendFeedback(db, 'top', { kind: 'top_user', text: 'A weekly summary' }, now + 15 * DAY);
    expect(await topUserAsk(db, 'top', now + 16 * DAY)).toBe(false);
  });

  it('usage_patterns counts the top-user card in distinct people, without account ids', async () => {
    const { snoozeTopUserAsk, sendFeedback } = await import('../../src/feedback/feedback.js');
    const { usagePatterns } = await import('../../src/insights/owner.js');
    const now = Date.UTC(2026, 11, 12, 12);
    const people = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    for (const p of [...people, 'synthetic-monitor']) {
      await registerDevice(db, p, 'UTC');
      await recordProductEvent(db, p, { name: 'screen_viewed', screen: 'top_user', appVersion: '1.2.4' }, now);
    }
    await recordProductEvent(db, 'p1', { name: 'screen_viewed', screen: 'top_user' }, now + 60_000); // same person again
    await sendFeedback(db, 'p1', { kind: 'top_user', text: 'Weekly summary' }, now);
    await sendFeedback(db, 'p2', { kind: 'message', text: 'Hello' }, now); // not the card
    await snoozeTopUserAsk(db, 'p3', now);
    await snoozeTopUserAsk(db, 'synthetic-monitor', now);
    // A "Not now" from before the event existed: only the account's last "Not now" time.
    await db.collection('users').doc('p4').update({ topUserAsk: { laterAt: now - 3_600_000, laters: 1 } });
    const out = await usagePatterns(db, '2026-12-12', '2026-12-12');
    expect(out.topUserCard).toEqual({ peopleShown: 6, peopleSentMessage: 'fewer than 5', peopleDismissed: 'fewer than 5' });
    expect((await db.collection('productEvents').where('name', '==', 'top_user_card_dismissed').get()).size).toBe(2);
    expect(JSON.stringify(out)).not.toMatch(/"p[1-6]"|synthetic-monitor/);
    // Outside the period: nothing.
    expect((await usagePatterns(db, '2026-12-01', '2026-12-02')).topUserCard).toEqual({ peopleShown: 0, peopleSentMessage: 0, peopleDismissed: 0 });
  });

  it('usage_patterns reports buttons, session lengths, sync triggers, tool calls and failure reasons', async () => {
    const { usagePatterns } = await import('../../src/insights/owner.js');
    const now = Date.UTC(2026, 11, 12, 12);
    const people = ['p1', 'p2', 'p3', 'p4', 'p5'];
    for (const p of [...people, 'synthetic-monitor']) {
      await registerDevice(db, p, 'UTC');
      await recordProductEvent(db, p, { name: 'action_tapped', action: 'help' }, now);
      await recordProductEvent(db, p, { name: 'app_backgrounded', length: '1m_5m' }, now);
    }
    await recordProductEvent(db, 'p1', { name: 'action_tapped', action: 'help' }, now + 1000);
    await recordProductEvent(db, 'p1', { name: 'action_tapped', action: 'setup_allow_claude' }, now);
    await recordProductEvent(db, 'p2', { name: 'sync_finished', outcome: 'success', durationMs: 900, trigger: 'pull' }, now);
    await db.collection('accessLog').add({ uid: 'p1', ok: true, at: now, tool: 'get_workouts', provider: 'claude' });
    await db.collection('accessLog').add({ uid: 'p1', ok: false, at: now, tool: 'get_workout', provider: 'claude', error: 'not_found' });
    await db.collection('accessLog').add({ uid: 'p2', ok: false, at: now, tool: 'get_recovery', provider: 'claude' });
    await db.collection('accessLog').add({ uid: 'synthetic-monitor', ok: false, at: now, tool: 'get_recovery', provider: 'claude', error: 'internal' });
    const out = await usagePatterns(db, '2026-12-12', '2026-12-12');
    expect(out.actions).toEqual({ help: { times: 6, people: 5 }, setup_allow_claude: { times: 1, people: 'fewer than 5' } });
    expect(out.sessionLengths).toEqual({ '1m_5m': { times: 5, people: 5 } });
    expect(out.syncTriggers).toEqual({ pull: { times: 1, people: 'fewer than 5' } });
    expect(out.toolCalls).toEqual({ get_workouts: 1, get_workout: 1, get_recovery: 1 });
    expect(out.failedCallsByReason).toEqual({ not_found: 1, not_recorded: 1 });
    expect(JSON.stringify(out)).not.toMatch(/"p[1-5]"|synthetic-monitor/);
  });

  it('stores messages under the account, shows the owner no account id, and deletes them with the account', async () => {
    const { sendFeedback, listFeedback } = await import('../../src/feedback/feedback.js');
    const now = Date.now();
    await registerDevice(db, 'writer', 'UTC');
    await accessCalls('writer', [0, 2, 5], now);
    await sendFeedback(db, 'writer', { kind: 'message', text: 'Sleep was missing', replyEmail: 'me@example.com', appVersion: '1.3.0' }, now);
    await sendFeedback(db, 'pre-signup', { kind: 'message', text: 'How do I connect ChatGPT?' }, now);
    const list = await listFeedback(db, 30, now + 1);
    expect(list.total).toBe(2);
    expect(list.messages[0]).toMatchObject({ kind: 'message', text: 'How do I connect ChatGPT?', fromTopUser: false, replyEmail: null });
    expect(list.messages[1]).toMatchObject({ text: 'Sleep was missing', fromTopUser: true, replyEmail: 'me@example.com', appVersion: '1.3.0' });
    expect(JSON.stringify(list)).not.toMatch(/writer|pre-signup/);
    expect((await db.collection('analyticsAccess').where('tool', '==', 'feedback').get()).size).toBe(1);
    await purgeUserData({ db, incoming: new DirBlobs(), data: new DirBlobs(), deleteAuthUser: async () => undefined }, 'writer');
    expect((await listFeedback(db, 30, now + 2)).total).toBe(1);
  });

  it('adds the reply email asked after sending, to that message of that account only', async () => {
    const { sendFeedback, addFeedbackEmail, listFeedback } = await import('../../src/feedback/feedback.js');
    const now = Date.now();
    await registerDevice(db, 'asker', 'UTC');
    const { id } = await sendFeedback(db, 'asker', { kind: 'message', text: 'Add Garmin please' }, now);
    expect(id).toMatch(/^[A-Za-z0-9]+$/);
    await expect(addFeedbackEmail(db, 'someone-else', { id, replyEmail: 'me@example.com' })).rejects.toMatchObject({ code: 'not-found' });
    await expect(addFeedbackEmail(db, 'asker', { id, replyEmail: 'not an email' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(addFeedbackEmail(db, 'asker', { id: '../x', replyEmail: 'me@example.com' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await addFeedbackEmail(db, 'asker', { id, replyEmail: ' me@example.com ' });
    const list = await listFeedback(db, 30, now + 1);
    expect(list.messages.find((m) => m.text === 'Add Garmin please')).toMatchObject({ replyEmail: 'me@example.com' });
  });
});
