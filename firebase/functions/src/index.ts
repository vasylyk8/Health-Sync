import { probeBatch, validateProbe, DiagnosticProbeError } from './diagnostics/probe.js';
import { createHash } from 'node:crypto';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getFunctions } from 'firebase-admin/functions';
import { getStorage } from 'firebase-admin/storage';
import { setGlobalOptions } from 'firebase-functions/v2';
import { defineBoolean, defineString } from 'firebase-functions/params';
import { HttpsError, onCall, onRequest, type CallableRequest } from 'firebase-functions/v2/https';
import { onObjectFinalized } from 'firebase-functions/v2/storage';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { buildInsightsProfiles as buildProfiles } from './insights/profile.js';
import { fcmSender, setPushSettings as savePushSettings, syncStoppedAlerts as sendSyncAlerts } from './push/push.js';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { REGION, LIMITS, RETIRED_TYPES, isReviewerUid } from './config.js';
import { FirestoreMeta, GcsBlobs } from './store/firestore.js';
import { FirestoreTokens } from './auth/tokens.js';
import { ingestObject } from './ingest/ingest.js';
import { compactType, finishReconcile } from './jobs/maintenance.js';
import { handleMcp } from './mcp/server.js';
import * as account from './account.js';
import { AccountError, beginDeletion, parseProvider, purgeRetiredType, purgeUserData, stripRetiredCategories, sweepDeletions } from './account.js';
import { log } from './log.js';
import { KrokOAuth } from './auth/oauth.js';
import { FirestoreOAuthStore } from './auth/oauth-store.js';
import { createOAuthRouter } from './auth/oauth-router.js';
import { AnalyticsEventError, recordProductEvent as recordAnalyticsEvent } from './analytics/events.js';
import { ALERT_CHECKS, HOURLY_WINDOW_DAYS, ROLLUP_WINDOW_DAYS, rebuildAnalyticsRollups } from './analytics/rollup.js';
import { handleAnalyticsMcp } from './analytics/mcp.js';
import { releasePendingRestores } from './analytics/archive.js';
import { buildWorkoutAreas } from './insights/areas.js';
import { RestBigQuery } from './costs/bigquery.js';
import { rebuildCostRollups } from './costs/rollup.js';
import { FinalSurgeClient } from './finalsurge/client.js';
import { KmsCrypter } from './finalsurge/crypto.js';
import { FirestorePlanStore } from './finalsurge/store.js';
import { connectFinalSurge as connectFS, disconnectFinalSurge as disconnectFS, finalSurgeOfferedTo, finalSurgeStatus, setFinalSurgeSharing as setFSSharing } from './finalsurge/connect.js';
import { syncUser } from './finalsurge/sync.js';
import { IntervalsClient } from './intervals/client.js';
import { FirestoreIntervalsStore } from './intervals/store.js';
import { disconnectIntervals as disconnectICU, intervalsCallback as handleIntervalsCallback, intervalsConnectResult as icuConnectResult, intervalsOfferedTo, intervalsStatus, startIntervalsConnect as startICU } from './intervals/connect.js';
import { revokeIntervalsUser, syncIntervalsUser } from './intervals/sync.js';

// Values written to functions/.env by the deploy workflow (see scripts/tasks/deploy.sh).
const INCOMING_BUCKET = defineString('INCOMING_BUCKET');
const DATA_BUCKET = defineString('DATA_BUCKET');
const PUBLIC_BASE_URL = defineString('PUBLIC_BASE_URL');
const OAUTH_BASE_URL = defineString('OAUTH_BASE_URL', { default: 'https://krok-1d60a.firebaseapp.com' });
const RUNTIME_SA = defineString('RUNTIME_SA');
const ENFORCE_APP_CHECK = defineBoolean('ENFORCE_APP_CHECK', { default: false });
/** Kill switch for "Help us build a better KROK" (consent screen, profiles, owner profile tools). Off until legal sign-off. */
const INSIGHTS_ENABLED = defineBoolean('INSIGHTS_ENABLED', { default: false });
/** Kill switch for server-sent notifications (sync alerts, feature news). Off until the APNs key is in Firebase. */
/** Test accounts that see the insights screen while INSIGHTS_ENABLED is off (comma-separated labels). */
const INSIGHTS_TESTERS = defineString('INSIGHTS_TESTERS', { default: '' });
const insightsOffered = (uid: string) => account.insightsOfferedTo(uid, INSIGHTS_ENABLED.value(), INSIGHTS_TESTERS.value());
const PUSH_ENABLED = defineBoolean('PUSH_ENABLED', { default: false });
/**
 * Final Surge planned workouts (docs/FINAL_SURGE.md). Off for everyone until FINAL_SURGE_ENABLED; the listed test accounts
 * (labels, as for INSIGHTS_TESTERS) see it before. FINAL_SURGE_KMS_KEY encrypts the login; FINAL_SURGE_SA is the only
 * identity allowed to decrypt it, and only the sync task runs as it.
 */
const FINAL_SURGE_ENABLED = defineBoolean('FINAL_SURGE_ENABLED', { default: false });
const FINAL_SURGE_TESTERS = defineString('FINAL_SURGE_TESTERS', { default: '' });
const FINAL_SURGE_KMS_KEY = defineString('FINAL_SURGE_KMS_KEY', { default: '' });
const FINAL_SURGE_SA = defineString('FINAL_SURGE_SA');
const finalSurgeOffered = (uid: string) => finalSurgeOfferedTo(uid, FINAL_SURGE_ENABLED.value(), FINAL_SURGE_TESTERS.value());
/**
 * Intervals.icu planned workouts (docs/INTERVALS.md), official OAuth. Off for everyone until INTERVALS_ENABLED; the listed
 * test accounts see it before. INTERVALS_KMS_KEY encrypts access tokens; INTERVALS_SA is the only identity allowed to
 * decrypt them. The client secret is read at run time from Secret Manager (intervals-client-secret), never from env.
 */
const INTERVALS_ENABLED = defineBoolean('INTERVALS_ENABLED', { default: false });
const INTERVALS_TESTERS = defineString('INTERVALS_TESTERS', { default: '' });
const INTERVALS_KMS_KEY = defineString('INTERVALS_KMS_KEY', { default: '' });
const INTERVALS_SA = defineString('INTERVALS_SA');
const INTERVALS_CLIENT_ID = defineString('INTERVALS_CLIENT_ID', { default: '' });
const INTERVALS_REDIRECT_URI = defineString('INTERVALS_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/intervals/callback' });
const intervalsOffered = (uid: string) => intervalsOfferedTo(uid, INTERVALS_ENABLED.value(), INTERVALS_TESTERS.value());

initializeApp();
setGlobalOptions({ region: REGION, serviceAccount: RUNTIME_SA });

let cached: ReturnType<typeof makeDeps> | undefined;
function makeDeps() {
  const db = getFirestore();
  const storage = getStorage();
  const tokens = new FirestoreTokens(db);
  return {
    db,
    meta: new FirestoreMeta(db),
    incoming: new GcsBlobs(storage.bucket(INCOMING_BUCKET.value())),
    data: new GcsBlobs(storage.bucket(DATA_BUCKET.value())),
    tokens,
  };
}
const deps = () => (cached ??= makeDeps());
let cachedOAuth: KrokOAuth | undefined;
const oauth = () => (cachedOAuth ??= new KrokOAuth(new FirestoreOAuthStore(deps().db), OAUTH_BASE_URL.value()));
let cachedRouter: ReturnType<typeof createOAuthRouter> | undefined;
let cachedPlans: FirestorePlanStore | undefined;
const plans = () => (cachedPlans ??= new FirestorePlanStore(deps().db));
let cachedAdc: ReturnType<typeof applicationDefault> | undefined;
const kmsToken = async () => (await (cachedAdc ??= applicationDefault()).getAccessToken()).access_token;
/** Throws (mapped to "unavailable") when the key is not configured, so connecting fails cleanly instead of storing a password unencrypted. */
const crypter = () => {
  try { return new KmsCrypter(FINAL_SURGE_KMS_KEY.value(), kmsToken); }
  catch { throw new AccountError('unavailable', 'Final Surge is not available right now.'); }
};
let cachedIcu: FirestoreIntervalsStore | undefined;
const icuStore = () => (cachedIcu ??= new FirestoreIntervalsStore(deps().db));
const icuCrypter = () => {
  try { return new KmsCrypter(INTERVALS_KMS_KEY.value(), kmsToken, fetch, 'krok-intervals'); }
  catch { throw new AccountError('unavailable', 'Intervals.icu is not available right now.'); }
};
const projectId = () => process.env.GCLOUD_PROJECT ?? process.env.GCP_PROJECT ?? (JSON.parse(process.env.FIREBASE_CONFIG ?? '{}') as { projectId?: string }).projectId ?? '';
let cachedIcuSecret: { value: string; at: number } | undefined;
/** KROK's Intervals.icu client secret from Secret Manager (cached 10 minutes). Empty when not set up yet. */
async function icuClientSecret(): Promise<string> {
  if (cachedIcuSecret && Date.now() - cachedIcuSecret.at < 600_000) return cachedIcuSecret.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/intervals-client-secret/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { log.warn('intervals problem', { job: 'intervalsCallback', check: 'client_secret', code: String(res.status) }); return ''; }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedIcuSecret = { value, at: Date.now() };
  return value;
}
const INTERVALS_QUEUE = `locations/${REGION}/functions/intervalsSyncTask`;
const enqueueIntervals = (uid: string, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(INTERVALS_QUEUE).enqueue({ uid }, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
const FINAL_SURGE_QUEUE = `locations/${REGION}/functions/finalSurgeSyncTask`;
const enqueueFinalSurge = (uid: string, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(FINAL_SURGE_QUEUE).enqueue({ uid }, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });

export const authorization = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, (req, res) => {
  cachedRouter ??= createOAuthRouter(oauth(), async (token) => {
    const decoded = await getAuth().verifyIdToken(token, true);
    return { uid: decoded.uid, apple: decoded.firebase.sign_in_provider === 'apple.com', reviewer: decoded.krokReviewer === true && decoded.firebase.sign_in_provider === 'password' };
  }, deps().tokens);
  cachedRouter(req, res);
});

// ---- Ingestion ------------------------------------------------------------------------------

export const ingest = onObjectFinalized(
  // Most uploads are small background syncs: several share one instance to cut cost (see docs/COSTS.md).
  { bucket: INCOMING_BUCKET, memory: '2GiB', cpu: 1, timeoutSeconds: 300, retry: true, maxInstances: 40, concurrency: 4 },
  async (event) => {
    const d = deps();
    await ingestObject(event.data.name, {
      incoming: d.incoming,
      data: d.data,
      meta: d.meta,
      onReconcileDone: (uid, type, rid) => finishReconcile(d, uid, type, rid).then(() => undefined),
    }, { sha256: event.data.metadata?.sha256 ?? '' });
  },
);

// ---- MCP connector --------------------------------------------------------------------------

export const mcp = onRequest(
  { memory: '2GiB', cpu: 1, timeoutSeconds: 60, concurrency: 4, maxInstances: 20, invoker: 'public' },
  async (req, res) => {
    const d = deps();
    try {
      await handleMcp(req, res, { tokens: d.tokens, limiter: d.tokens, accessLog: d.tokens, connections: d.tokens, meta: d.meta, data: d.data, incoming: d.incoming, oauth: oauth(),
        plans: plans(), planToolsFor: finalSurgeOffered, intervals: icuStore(), intervalsFor: intervalsOffered });
    } catch (err) {
      log.error('mcp request failed', { code: (err as { code?: string }).code ?? 'internal' });
      if (!res.headersSent) res.status(500).json({ error: 'internal' });
    }
  },
);

export const analyticsMcp = onRequest(
  { memory: '512MiB', cpu: 1, timeoutSeconds: 60, concurrency: 8, maxInstances: 5, invoker: 'public' },
  async (req, res) => {
    try { await handleAnalyticsMcp(req, res, { db: deps().db, limiter: deps().tokens, insights: INSIGHTS_ENABLED.value() }); }
    catch (err) {
      log.error('analytics mcp request failed', { code: (err as { code?: string }).code ?? 'internal' });
      if (!res.headersSent) res.status(500).set('Cache-Control', 'no-store').json({ error: 'internal' });
    }
  },
);

export const healthz = onRequest({ memory: '256MiB', invoker: 'public' }, (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ ok: true, time: new Date().toISOString() });
});

// ---- App-facing actions (require Firebase Auth; App Check enforced once validated) -----------

function uidOf(req: CallableRequest): string {
  if (!req.auth?.uid) throw new HttpsError('unauthenticated', 'Sign-in required.');
  return req.auth.uid;
}

function wrap<T>(fn: (req: CallableRequest) => Promise<T>) {
  return async (req: CallableRequest) => {
    try {
      return await fn(req);
    } catch (err) {
      if (err instanceof AccountError || err instanceof AnalyticsEventError) throw new HttpsError(err.code, err.message);
      throw err;
    }
  };
}

const callableOpts = { enforceAppCheck: ENFORCE_APP_CHECK, memory: '256MiB' as const };

export const registerDevice = onCall(callableOpts, wrap((req) => account.registerDevice(deps().db, uidOf(req), (req.data as { tz?: unknown })?.tz)));

export const recordProductEvent = onCall(callableOpts, wrap((req) => recordAnalyticsEvent(deps().db, uidOf(req), req.data, Date.now(),
  { apple: (req.auth?.token.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider === 'apple.com' })));

export const createConnectorLink = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const provider = parseProvider((req.data as { provider?: unknown })?.provider);
  if (!(await deps().tokens.hit(`link_${uid}`, 20, 3_600_000))) throw new HttpsError('resource-exhausted', 'Too many new links. Try again later.');
  return account.createConnectorLink(deps().db, uid, provider, PUBLIC_BASE_URL.value());
}));

export const getStatus = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const [status, finalSurge, intervals] = await Promise.all([
    account.getStatus(deps().db, uid, { insightsOffered: insightsOffered(uid) }),
    finalSurgeStatus(plans(), uid, finalSurgeOffered(uid)),
    intervalsStatus(icuStore(), uid, intervalsOffered(uid)),
  ]);
  return { ...status, finalSurge, intervals };
}));

export const setInsightsConsent = onCall(callableOpts, wrap((req) => { const uid = uidOf(req); return account.setInsightsConsent(deps().db, uid, req.data, { offered: insightsOffered(uid) }); }));
/** Notification settings and push token. Sending is off until the APNs key is uploaded and PUSH_ENABLED is on. */
export const setPushSettings = onCall(callableOpts, wrap((req) => savePushSettings(deps().db, uidOf(req), req.data)));

export const setCategories = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return account.setCategories(d.db, { meta: d.meta, data: d.data }, uidOf(req), (req.data as { categories?: unknown })?.categories);
}));

export const setRaceGoal = onCall(callableOpts, wrap((req) => account.setRaceGoal(deps().db, uidOf(req), req.data)));

export const batchExists = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const d = deps();
  return { exists: await account.batchExists({ meta: d.meta, incoming: d.incoming }, uid, (req.data as { batchId?: unknown })?.batchId) };
}));

export const disconnectProvider = onCall(callableOpts, wrap(async (req) => {
  await account.disconnect(deps().db, uidOf(req), parseProvider((req.data as { provider?: unknown })?.provider));
  return { ok: true };
}));

// ---- Final Surge planned workouts (docs/FINAL_SURGE.md) --------------------------------------

export const connectFinalSurge = onCall({ ...callableOpts, timeoutSeconds: 60 }, wrap((req) => {
  const uid = uidOf(req);
  return connectFS({ store: plans(), crypter: crypter(), client: new FinalSurgeClient(), hit: (k, l, w) => deps().tokens.hit(k, l, w), enqueueSync: (u) => enqueueFinalSurge(u) },
    uid, req.data, finalSurgeOffered(uid));
}));

export const disconnectFinalSurge = onCall(callableOpts, wrap((req) => disconnectFS(plans(), uidOf(req))));

export const setFinalSurgeSharing = onCall(callableOpts, wrap((req) => setFSSharing(plans(), uidOf(req), req.data)));

/** The only function that can decrypt a Final Surge login (it runs as FINAL_SURGE_SA). One account per task. */
export const finalSurgeSyncTask = onTaskDispatched(
  { serviceAccount: FINAL_SURGE_SA, retryConfig: { maxAttempts: 2, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '256MiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    const result = await syncUser({ store: plans(), crypter: new KmsCrypter(FINAL_SURGE_KMS_KEY.value(), kmsToken), client: new FinalSurgeClient() }, uid);
    // The first import of a long history continues in a couple of minutes instead of waiting for the schedule.
    if (result.outcome === 'more') await enqueueFinalSurge(uid, 120).catch(() => undefined);
  },
);

/** Every 3 hours: queues a sync for each Final Surge connection that is due (the queue spreads and caps them). */
export const finalSurgeSchedule = onSchedule({ schedule: '41 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await plans().dueConnections(now, 2000); }
  catch (err) {
    // Right after the first deploy the Firestore index for this query may still be building.
    if ((err as { code?: number }).code === 9) { log.info('finalsurge schedule waiting for index', { job: 'finalSurgeSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    // Named per account and slot, so an overlapping run cannot queue the same account twice.
    try { await enqueueFinalSurge(uid, 0, `fs-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('finalsurge problem', { job: 'finalSurgeSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('finalsurge schedule', { job: 'finalSurgeSchedule', count: queued });
});

// ---- Intervals.icu planned workouts (docs/INTERVALS.md) ---------------------------------------

export const startIntervalsConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startICU({ store: icuStore(), config: { clientId: INTERVALS_CLIENT_ID.value(), clientSecret: '', redirectUri: INTERVALS_REDIRECT_URI.value() }, hit: (k, l, w) => deps().tokens.hit(k, l, w) },
    uid, intervalsOffered(uid));
}));

export const intervalsConnectResult = onCall(callableOpts, wrap((req) => { const uid = uidOf(req); return icuConnectResult(icuStore(), uid, req.data, intervalsOffered(uid)); }));

export const disconnectIntervals = onCall(callableOpts, wrap((req) => disconnectICU({ store: icuStore(), enqueueRevoke: (u) => enqueueIntervals(u) }, uidOf(req))));

/** Intervals.icu sends the browser here after the athlete approves or declines (hosting: /connect/intervals/callback). */
export const intervalsCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://intervals?status=error';
  try {
    target = await handleIntervalsCallback({
      store: icuStore(), crypter: icuCrypter(), client: new IntervalsClient(), enqueueSync: (u) => enqueueIntervals(u),
      config: { clientId: INTERVALS_CLIENT_ID.value(), clientSecret: await icuClientSecret(), redirectUri: INTERVALS_REDIRECT_URI.value() },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('intervals problem', { job: 'intervalsCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** The only function that can decrypt an Intervals.icu token (it runs as INTERVALS_SA): syncs one account, or revokes after a disconnect. */
export const intervalsSyncTask = onTaskDispatched(
  { serviceAccount: INTERVALS_SA, retryConfig: { maxAttempts: 3, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '256MiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    const d = { store: icuStore(), crypter: new KmsCrypter(INTERVALS_KMS_KEY.value(), kmsToken, fetch, 'krok-intervals'), client: new IntervalsClient() };
    const conn = await d.store.getConnection(uid);
    if (conn?.status === 'disconnecting') {
      if ((await revokeIntervalsUser(d, uid)) === 'retry') throw new Error('Intervals.icu revoke will be retried.');
      return;
    }
    await syncIntervalsUser(d, uid);
  },
);

/** Every 3 hours: queues a sync (or a pending revoke) for each Intervals.icu connection that is due. */
export const intervalsSchedule = onSchedule({ schedule: '23 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await icuStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('intervals schedule waiting for index', { job: 'intervalsSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueIntervals(uid, 0, `icu-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('intervals problem', { job: 'intervalsSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('intervals schedule', { job: 'intervalsSchedule', count: queued });
});

export const deleteAllData = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  await beginDeletion(deps().db, uid);
  // Access is already cut off. If queueing the purge fails, the account must not stay half-deleted with
  // an error shown to the user: the sweep below finishes it within minutes.
  try {
    await getFunctions().taskQueue(`locations/${REGION}/functions/purgeUserTask`).enqueue({ uid });
  } catch (err) {
    log.error('purge enqueue failed; the sweep will finish the deletion', { code: (err as { code?: string }).code ?? 'internal' });
  }
  return { ok: true };
}));

export const purgeUserTask = onTaskDispatched(
  { retryConfig: { maxAttempts: 50, minBackoffSeconds: 60, maxBackoffSeconds: 3600 }, rateLimits: { maxConcurrentDispatches: 5 }, memory: '512MiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    const d = deps();
    await purgeUserData({ db: d.db, incoming: d.incoming, data: d.data, deleteAuthUser: (u) => getAuth().deleteUser(u) }, uid);
  },
);

// ---- Scheduled maintenance ------------------------------------------------------------------

export const sweepStuckDeletions = onSchedule({ schedule: 'every 60 minutes', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const d = deps();
  const res = await sweepDeletions({ db: d.db, incoming: d.incoming, data: d.data, deleteAuthUser: (u) => getAuth().deleteUser(u) });
  if (res.purged || res.failed) log.info('deletion sweep', { job: 'sweepStuckDeletions', count: res.purged, failed: res.failed });
});

export const purgeInactive = onSchedule({ schedule: 'every day 02:17', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const d = deps();
  const cutoff = Date.now() - LIMITS.purgeAfterMs;
  const stale = await d.db.collection('users').where('lastVisibleAt', '<', cutoff).limit(500).get();
  const never = await d.db.collection('users').where('lastVisibleAt', '==', null).where('createdAt', '<', cutoff).limit(500).get();
  const queue = getFunctions().taskQueue(`locations/${REGION}/functions/purgeUserTask`);
  for (const doc of [...stale.docs, ...never.docs]) {
    if (doc.get('deleting') === true || isReviewerUid(doc.id)) continue;
    await beginDeletion(d.db, doc.id);
    await queue.enqueue({ uid: doc.id });
  }
  log.info('inactive purge scheduled', { job: 'purgeInactive', count: stale.size + never.size });
});

/** Deletes data of batch types that were removed from the product (glucose, medications, heart alerts, symptoms, mood). Drains itself; a no-op once nothing is left. */
export const purgeRetiredTypes = onSchedule({ schedule: 'every day 04:11', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const d = deps();
  const snap = await d.db.collectionGroup('types').where('type', 'in', [...RETIRED_TYPES]).limit(200).get();
  let n = 0;
  for (const doc of snap.docs) {
    const uid = doc.ref.parent.parent?.id;
    if (!uid) continue;
    await purgeRetiredType(d, uid, doc.get('type') as string);
    await stripRetiredCategories(d.db, uid);
    n++;
  }
  if (n) log.info('retired types purged', { job: 'purgeRetiredTypes', count: n });
});

export const compactFragmented = onSchedule({ schedule: 'every 6 hours', timeZone: 'UTC', memory: '2GiB', timeoutSeconds: 540 }, async () => {
  const d = deps();
  const snap = await d.db.collectionGroup('types').where('fragmented', '==', true).limit(100).get();
  let n = 0;
  for (const doc of snap.docs) {
    const uid = doc.ref.parent.parent?.id;
    if (!uid) continue;
    n += await compactType(d, uid, doc.get('type') as string).catch(() => 0);
  }
  log.info('compaction run', { job: 'compactFragmented', count: n });
});

/**
 * Hourly: today and yesterday are rewritten so usage numbers are at most an hour old (a few thousand reads).
 * At 03:07 UTC the last 40 days are rewritten (retention cohorts mature, funnel steps of older installs progress)
 * and yesterday's checks are reported: a problem that means lost data or a broken promise raises an alert.
 */
export const rollupProductAnalytics = onSchedule({ schedule: '7 * * * *', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const now = Date.now();
  const daily = new Date(now).getUTCHours() === 3;
  try {
    // Reinstall shares nobody claimed within a day are added first (see analytics/archive.ts).
    await releasePendingRestores(deps().db, now);
    const result = await rebuildAnalyticsRollups(deps().db, now, daily ? ROLLUP_WINDOW_DAYS : HOURLY_WINDOW_DAYS);
    log.info('analytics rollup', { job: 'rollupProductAnalytics', count: result.days, records: result.access + result.events + result.batches });
    if (daily) {
      const yesterday = result.rollups.at(-2), today = result.rollups.at(-1);
      const problems = new Set([...(yesterday?.checks ?? []), ...(today?.stored ? (today.checks ?? []).filter((c) => c === 'past_deletion_date') : [])]);
      for (const check of problems) if (ALERT_CHECKS.has(check)) log.warn('analytics problem', { job: 'rollupProductAnalytics', check, date: yesterday?.date });
    }
  } catch (err) {
    log.error('analytics problem', { job: 'rollupProductAnalytics', check: 'rollup_failed', code: (err as { code?: string }).code ?? 'internal' });
    throw err;
  }
});

/** Daily: rebuilds the insights profile of each person who said yes. Does nothing while INSIGHTS_ENABLED is off. */
export const buildInsightsProfiles = onSchedule({ schedule: 'every day 05:23', timeZone: 'UTC', memory: '2GiB', cpu: 1, timeoutSeconds: 540 }, async () => {
  if (!INSIGHTS_ENABLED.value()) return;
  const d = deps();
  await buildProfiles({ db: d.db, meta: d.meta, data: d.data });
  // Rough workout areas of people who agreed to the notice that includes them (squares with 5+ people only).
  await buildWorkoutAreas({ db: d.db, meta: d.meta, data: d.data });
});

/** Daily: "KROK stopped syncing" to people whose phone has not synced for 3 days (at most weekly). Off while PUSH_ENABLED is off. */
export const syncStoppedAlerts = onSchedule({ schedule: 'every day 17:13', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  if (!PUSH_ENABLED.value()) return;
  await sendSyncAlerts(deps().db, await fcmSender());
});

/**
 * Every 6 hours (after the analytics job): reads this project's rows from the Cloud Billing export (BigQuery) and the
 * AI test spend written by the evals, rewrites this and last month of costRollups, and emails (via the "KROK spending needs
 * attention" alert) budget thresholds, a month-end forecast over budget, spikes and a silent billing export, each once.
 */
export const rollupCosts = onSchedule({ schedule: '37 */6 * * *', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 300 }, async () => {
  const project = process.env.GCLOUD_PROJECT ?? process.env.GCP_PROJECT ?? (JSON.parse(process.env.FIREBASE_CONFIG ?? '{}') as { projectId?: string }).projectId ?? '';
  const credential = applicationDefault();
  const bq = project ? new RestBigQuery(project, async () => (await credential.getAccessToken()).access_token) : null;
  try {
    const result = await rebuildCostRollups(deps().db, bq, project);
    log.info('cost rollup', { job: 'rollupCosts', count: result.days, records: result.billing.rows, status: result.billing.connected ? 'connected' : result.billing.reason ?? 'not_connected' });
    for (const p of result.newProblems) log.warn('cost problem', { job: 'rollupCosts', check: p.check, date: p.date ?? result.status.month });
  } catch (err) {
    log.error('cost problem', { job: 'rollupCosts', check: 'rollup_failed', code: (err as { code?: string }).code ?? 'internal' });
    throw err;
  }
});

/** Authenticated request-local upload/ingestion/readback. Never writes production user data. */
export const diagnosticProbe = onCall({ enforceAppCheck: ENFORCE_APP_CHECK, memory: '2GiB', cpu: 1, concurrency: 2, maxInstances: 3, timeoutSeconds: 300 }, wrap(async req => {
  const uid = uidOf(req);
  try { validateProbe(uid, req.data); } catch { throw new HttpsError('invalid-argument', 'Invalid diagnostic request or account mismatch.'); }
  if (!(await deps().tokens.hit(`diagnostic_${uid}`, 240, 3_600_000))) throw new HttpsError('resource-exhausted', 'Diagnostic request limit reached.');
  const user = await deps().meta.getUser(uid);
  if (!user || user.deleting) throw new HttpsError('failed-precondition', 'Account unavailable.');
  try { return await probeBatch(uid, req.data, user); }
  catch (error) { if (error instanceof DiagnosticProbeError) throw new HttpsError('failed-precondition', error.message); throw new HttpsError('internal', 'Diagnostic ingestion/readback failed.'); }
}));
