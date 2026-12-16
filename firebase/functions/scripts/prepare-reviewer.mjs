// Provision only after deployment/owner approval. Dry-run is the default.
// Passwords remain in environment variables, never files, logs or listing metadata.
import { existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { UID as monitorUid, TZ } from '../../../scripts/synthetic/data.mjs';
import { REVIEWER_CATEGORIES as CATEGORIES, reviewerBatches as batches } from '../../../scripts/synthetic/reviewer.mjs';
import { reviewerPlan } from '../../../scripts/synthetic/reviewer-plan.mjs';
import { reviewerPolar } from '../../../scripts/synthetic/reviewer-polar.mjs';

const project = process.env.GCP_PROJECT_ID;
const uid = process.env.KROK_REVIEWER_UID ?? 'krok-reviewer-directory';
const email = process.env.KROK_REVIEWER_EMAIL;
const password = process.env.KROK_REVIEWER_PASSWORD;
const apply = process.argv.includes('--apply');
const reuse = process.argv.includes('--reuse');
const reseed = process.argv.includes('--reseed');
if (!['krok-1d60a', 'demo-health-sync'].includes(project)) throw new Error('Use the confirmed KROK project or the local demo-health-sync emulator.');
if (!/^krok-reviewer-[A-Za-z0-9_-]{1,80}$/.test(uid) || uid === monitorUid) throw new Error('A dedicated reviewer UID is required.');
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !password || password.length < 20) throw new Error('Provide reviewer email and a password of at least 20 characters through environment variables.');
const fixtures = batches();
if (!apply) {
  console.log(`Dry-run: prepare dedicated synthetic reviewer in ${project}, with ${fixtures.length} fixture batches. No cloud resources changed.`);
  process.exit(0);
}
initializeApp({ projectId: project });
const auth = getAuth(), db = getFirestore();
const ref = db.doc(`users/${uid}`);
const existingDoc = await ref.get();
let existingAuth;
try { existingAuth = await auth.getUser(uid); }
catch (error) { if (error.code !== 'auth/user-not-found') throw error; }
if ((existingDoc.exists && existingDoc.get('synthetic') !== true)
  || (existingAuth && (existingAuth.email !== email || existingAuth.customClaims?.krokReviewer !== true))) {
  throw new Error('Refusing to replace an account that is not the dedicated synthetic reviewer.');
}
if (existingDoc.get('deleting') === true) throw new Error('Reviewer account is being deleted; wait for cleanup before reprovisioning.');
if (reuse && !reseed && existingAuth && existingDoc.exists) {
  console.log('Dedicated synthetic reviewer already exists; preserving password, grants and fixtures. Verification follows.');
  process.exit(0);
}
if (existingAuth) {
  if (!reuse) {
    await auth.updateUser(uid, { password, disabled: false });
    await auth.revokeRefreshTokens(uid);
  }
} else {
  await auth.createUser({ uid, email, password });
}
await auth.setCustomUserClaims(uid, { ...(existingAuth?.customClaims ?? {}), krokReviewer: true });
if (!existingDoc.exists) {
  await ref.set({ generation: 1, deleting: false, createdAt: Date.now(), lastVisibleAt: Date.now(), tz: TZ,
    connections: {}, links: {}, categories: CATEGORIES, synthetic: true });
} else if (!reuse) {
  // Password rotation must invalidate opaque MCP grants too, not only Firebase sessions.
  await ref.update({ 'oauthEpochs.claude': FieldValue.increment(1), 'oauthEpochs.chatgpt': FieldValue.increment(1), connections: {} });
}
if (existingDoc.exists) await ref.update({ lastVisibleAt: Date.now() });
if (reseed) await ref.update({ categories: CATEGORIES });
// Sample Final Surge plan (no login, never synced) so reviewers can try the training-plan screen and tools.
// Only written when missing or reseeding, and only over another sample: a real connection is never replaced.
const planRef = ref.collection('integrations').doc('finalsurge');
const currentPlan = await planRef.get();
if (!currentPlan.exists || (reseed && currentPlan.get('sample') === true)) {
  const { connection, plans } = reviewerPlan();
  const batch = db.batch();
  for (const old of (await ref.collection('plannedWorkouts').get()).docs) batch.delete(old.ref);
  batch.set(planRef, connection);
  for (const p of plans) batch.set(ref.collection('plannedWorkouts').doc(p.key), p);
  await batch.commit();
}
// Sample Polar connection (no tokens, never synced) so reviewers can see Polar in Connections.
// Only written when missing or reseeding a Polar sample: never replaces a real connection or other providers.
const polarRef = ref.collection('integrations').doc('polar');
const currentPolar = await polarRef.get();
if (!currentPolar.exists || (reseed && currentPolar.get('sample') === true)) {
  const { connection } = reviewerPolar();
  await polarRef.set(connection);
}
// Sample Concept2 workouts (no tokens, never synced) so reviewers can test erg results with splits and stroke rate.
// Scoped only to Concept2; never replaces a real connection or wipes other providers.
const c2Ref = ref.collection('integrations').doc('concept2');
const currentC2 = await c2Ref.get();
if (!currentC2.exists || (reseed && currentC2.get('sample') === true)) {
  const now = Date.now();
  const prevVersion = Number(currentC2.get('connVersion') ?? 0);
  const connVersion = prevVersion + 1;
  const gen = Number((await ref.get()).get('generation') ?? 1);
  const endMs = Date.parse('2024-03-06T07:30:00Z');
  const startMs = endMs - 20 * 60_000;
  await c2Ref.set({
    provider: 'concept2', connVersion, tokens: null, scope: ['results:read'], status: 'ok', errorCode: null,
    connectedAt: now, lastSyncAt: now, lastAttemptAt: now, lastFullReconcileAt: now, initialDone: true,
    notBefore: 0, failures: 0, leaseUntil: 0, workouts: 1, knownIds: { 'sample-row-1': endMs }, sample: true,
  });
  // Parquet files are written when compiled lib/ is present (production reviewer provisioning runs npm run build first).
  if (existsSync(new URL('../lib/sources/store.js', import.meta.url))) {
    const { FirestoreMeta, GcsBlobs } = await import('../lib/store/firestore.js');
    const { putRecords, purgeProvider } = await import('../lib/sources/store.js');
    const sourceDeps = { meta: new FirestoreMeta(db), data: new GcsBlobs(getStorage().bucket(`${project}-data`)), now: () => now };
    if (prevVersion > 0) await purgeProvider(sourceDeps, uid, 'concept2', prevVersion);
    await putRecords(sourceDeps, {
      uid, provider: 'concept2', label: 'Concept2', connVersion, generation: gen,
      window: { start: Date.parse('2024-01-01T00:00:00Z'), end: now },
      workouts: [{
        providerId: 'sample-row-1', s: startMs, e: endMs, actName: 'Rowing', sport: 'rower',
        dur: 1200, dist: 5000, en: 280, hrAvg: 152, hrMax: 168, tz: TZ, device: 'ErgData',
        laps: [
          { kind: 'split', distance_m: 2500, duration_s: 605, pace_s_per_500m: 121.0, stroke_rate_spm: 24, hr_avg_bpm: 148 },
          { kind: 'split', distance_m: 2500, duration_s: 595, pace_s_per_500m: 119.0, stroke_rate_spm: 26, hr_avg_bpm: 156 },
        ],
        metrics: { workout_type: 'FixedDistanceSplits', stroke_rate_spm: 25, drag_factor: 120, pace_s_per_500m: 120.0, verified: true },
      }],
    });
  }
}
// Sample Lyfta strength workout (no tokens, never synced) so reviewers can test strength sets.
// Scoped only to Lyfta; never replaces a real connection or wipes other providers.
const lyftaRef = ref.collection('integrations').doc('lyfta');
const currentLyfta = await lyftaRef.get();
if (!currentLyfta.exists || (reseed && currentLyfta.get('sample') === true)) {
  const now = Date.now();
  const prevVersion = Number(currentLyfta.get('connVersion') ?? 0);
  const connVersion = prevVersion + 1;
  const gen = Number((await ref.get()).get('generation') ?? 1);
  const startMs = Date.parse('2024-03-05T17:00:00Z');
  const endMs = startMs + 50 * 60_000;
  await lyftaRef.set({
    provider: 'lyfta', connVersion, tokens: null, scope: ['training:read'], status: 'ok', errorCode: null,
    connectedAt: now, lastSyncAt: now, lastAttemptAt: now, lastFullReconcileAt: now, initialDone: true,
    notBefore: 0, failures: 0, leaseUntil: 0, workouts: 1, knownIds: { 'sample-strength-1': startMs }, sample: true,
  });
  if (existsSync(new URL('../lib/sources/store.js', import.meta.url))) {
    const { FirestoreMeta, GcsBlobs } = await import('../lib/store/firestore.js');
    const { putRecords, purgeProvider } = await import('../lib/sources/store.js');
    const sourceDeps = { meta: new FirestoreMeta(db), data: new GcsBlobs(getStorage().bucket(`${project}-data`)), now: () => now };
    if (prevVersion > 0) await purgeProvider(sourceDeps, uid, 'lyfta', prevVersion);
    await putRecords(sourceDeps, {
      uid, provider: 'lyfta', label: 'Lyfta', connVersion, generation: gen,
      window: { start: Date.parse('2024-01-01T00:00:00Z'), end: now },
      workouts: [{
        providerId: 'sample-strength-1', s: startMs, e: endMs, actName: 'Traditional Strength Training', sport: 'Upper Strength', dur: 3000,
        sets: [
          { exercise: 'Bench Press', exercise_type: 'weight_reps', set_type: 'warmup', weight_kg: 60, reps: 8 },
          { exercise: 'Bench Press', exercise_type: 'weight_reps', set_type: 'normal', weight_kg: 80, reps: 5, rir: 2 },
          { exercise: 'Bench Press', exercise_type: 'weight_reps', set_type: 'normal', weight_kg: 85, reps: 5, rir: 1, pr_type: '1RM', pr_value: 99 },
        ],
        metrics: { total_volume_kg: 1305, exercise_count: 1, set_count: 3 },
      }],
    });
  }
}
// Sample Withings body composition, sleep and workout records (no tokens, never synced) for reviewer testing.
// Scoped only to Withings; never replaces a real connection or wipes other providers.
const wtRef = ref.collection('integrations').doc('withings');
const currentWt = await wtRef.get();
if (!currentWt.exists || (reseed && currentWt.get('sample') === true)) {
  const now = Date.now();
  const prevVersion = Number(currentWt.get('connVersion') ?? 0);
  const connVersion = prevVersion + 1;
  const gen = Number((await ref.get()).get('generation') ?? 1);
  const startMs = Date.parse('2024-03-07T08:00:00Z');
  const endMs = startMs + 35 * 60_000;
  await wtRef.set({
    provider: 'withings', connVersion, tokens: null, scope: ['user.metrics', 'user.activity', 'user.sleepevents'],
    status: 'ok', errorCode: null, connectedAt: now, lastSyncAt: now, lastAttemptAt: now, lastFullReconcileAt: now,
    initialDone: true, notBefore: 0, failures: 0, leaseUntil: 0, workouts: 1, days: 1,
    knownWorkoutIds: { 'sample-walk-1': endMs }, sample: true,
  });
  if (existsSync(new URL('../lib/sources/store.js', import.meta.url))) {
    const { FirestoreMeta, GcsBlobs } = await import('../lib/store/firestore.js');
    const { putRecords, purgeProvider } = await import('../lib/sources/store.js');
    const sourceDeps = { meta: new FirestoreMeta(db), data: new GcsBlobs(getStorage().bucket(`${project}-data`)), now: () => now };
    if (prevVersion > 0) await purgeProvider(sourceDeps, uid, 'withings', prevVersion);
    await putRecords(sourceDeps, {
      uid, provider: 'withings', label: 'Withings', connVersion, generation: gen,
      window: { start: Date.parse('2024-01-01T00:00:00Z'), end: now },
      days: [{
        day: '2024-03-07',
        m: {
          bodyMassKg: 71.4, bodyFatPct: 16.2, leanMassKg: 59.8, withings_muscle_mass_kg: 56.7,
          withings_bone_mass_kg: 3.1, withings_hydration_kg: 43.2, withings_visceral_fat: 4,
          sleepAsleepMin: 452, sleepDeepMin: 98, sleepRemMin: 105, sleepCoreMin: 249,
          withings_sleep_score: 86, steps: 9420,
        },
      }],
      workouts: [{
        providerId: 'sample-walk-1', s: startMs, e: endMs, actName: 'Walking', sport: 'walking',
        dur: 2100, dist: 3100, en: 165, hrAvg: 104, hrMax: 118, tz: TZ,
        metrics: { steps: 3900, floors_climbed: 8 },
      }],
    });
  }
}
// Sample Wahoo ride and power zone records (no tokens, never synced) for reviewer testing.
// Scoped only to Wahoo; never replaces a real connection or wipes other providers.
const whRef = ref.collection('integrations').doc('wahoo');
const currentWh = await whRef.get();
if (!currentWh.exists || (reseed && currentWh.get('sample') === true)) {
  const now = Date.now();
  const prevVersion = Number(currentWh.get('connVersion') ?? 0);
  const connVersion = prevVersion + 1;
  const gen = Number((await ref.get()).get('generation') ?? 1);
  const startMs = Date.parse('2024-03-08T07:30:00Z');
  const endMs = startMs + 65 * 60_000;
  await whRef.set({
    provider: 'wahoo', connVersion, providerUserId: null, tokens: null,
    scope: ['user_read', 'workouts_read', 'power_zones_read', 'offline_data'],
    status: 'ok', errorCode: null, connectedAt: now, lastSyncAt: now, lastAttemptAt: now, lastFullReconcileAt: now,
    initialDone: true, notBefore: 0, failures: 0, leaseUntil: 0, workouts: 1, days: 1,
    knownWorkoutIds: { 'sample-ride-1': endMs }, sample: true,
  });
  if (existsSync(new URL('../lib/sources/store.js', import.meta.url))) {
    const { FirestoreMeta, GcsBlobs } = await import('../lib/store/firestore.js');
    const { putRecords, purgeProvider } = await import('../lib/sources/store.js');
    const sourceDeps = { meta: new FirestoreMeta(db), data: new GcsBlobs(getStorage().bucket(`${project}-data`)), now: () => now };
    if (prevVersion > 0) await purgeProvider(sourceDeps, uid, 'wahoo', prevVersion);
    await putRecords(sourceDeps, {
      uid, provider: 'wahoo', label: 'Wahoo', connVersion, generation: gen,
      window: { start: Date.parse('2024-01-01T00:00:00Z'), end: now },
      days: [{
        day: '2024-03-08',
        m: {
          wahoo_ftp_w: 265, wahoo_critical_power_w: 258, wahoo_power_zone_count: 7,
          wahoo_power_zone_1_w: 145, wahoo_power_zone_2_w: 199, wahoo_power_zone_3_w: 238,
          wahoo_power_zone_4_w: 278, wahoo_power_zone_5_w: 318, wahoo_power_zone_6_w: 397,
        },
      }],
      workouts: [{
        providerId: 'sample-ride-1', s: startMs, e: endMs, actName: 'Cycling', sport: 'biking_road',
        dur: 3900, dist: 34200, en: 840, hrAvg: 148, tz: TZ,
        metrics: {
          wahoo_ascent_m: 410, wahoo_cadence_avg_rpm: 88, wahoo_power_avg_w: 215,
          wahoo_power_np_w: 232, wahoo_power_tss: 82.4, wahoo_speed_avg_mps: 8.77, wahoo_work_kj: 838.5,
        },
      }],
    });
  }
}
// Sample Garmin Connect export-ZIP records for reviewer testing (scoped only to Garmin).
const gmnRef = ref.collection('integrations').doc('garmin');
const currentGmn = await gmnRef.get();
if (!currentGmn.exists || (reseed && currentGmn.get('sample') === true)) {
  const now = Date.now();
  const prevVersion = Number(currentGmn.get('connVersion') ?? 0);
  const connVersion = prevVersion + 1;
  const gen = Number((await ref.get()).get('generation') ?? 1);
  const startMs = Date.parse('2024-03-09T07:00:00Z');
  const endMs = startMs + 48 * 60_000;
  await gmnRef.set({
    provider: 'garmin', connVersion, status: 'ready', generation: gen,
    workouts: 1, days: 1, skippedFiles: 0, importedWorkoutsInRun: 1, importedDaysInRun: 1,
    runMinDay: '2024-03-09', runMaxDay: '2024-03-09',
    lastSyncAt: now, earliestDay: '2024-03-09', latestDay: '2024-03-09', updatedAt: now, sample: true,
  });
  if (existsSync(new URL('../lib/sources/store.js', import.meta.url))) {
    const { FirestoreMeta, GcsBlobs } = await import('../lib/store/firestore.js');
    const { putRecords, purgeProvider } = await import('../lib/sources/store.js');
    const sourceDeps = { meta: new FirestoreMeta(db), data: new GcsBlobs(getStorage().bucket(`${project}-data`)), now: () => now };
    if (prevVersion > 0) await purgeProvider(sourceDeps, uid, 'garmin', prevVersion);
    await putRecords(sourceDeps, {
      uid, provider: 'garmin', label: 'Garmin Connect', connVersion, generation: gen,
      window: { start: Date.parse('2024-01-01T00:00:00Z'), end: now },
      days: [{
        day: '2024-03-09',
        m: {
          steps: 10420, restingHr: 49, activeKcal: 610, basalKcal: 1680, hrvRmssd: 58, vo2max: 53,
          garmin_body_battery_high: 92, garmin_body_battery_low: 28, garmin_load_acute: 640,
        },
      }],
      workouts: [{
        providerId: 'sample-run-1', s: startMs, e: endMs, actName: 'Running', sport: 'running',
        dur: 2880, dist: 10200, en: 645, hrAvg: 152, hrMax: 174, tz: TZ,
        metrics: { garmin_ascent_m: 95, garmin_cadence_avg: 176, garmin_training_effect_aerobic: 3.4 },
      }],
    });
  }
}
// Sample Suunto records for reviewer testing (scoped only to Suunto).
const suuntoRef = ref.collection('integrations').doc('suunto');
const currentSuunto = await suuntoRef.get();
if (!currentSuunto.exists || (reseed && currentSuunto.get('sample') === true)) {
  const now = Date.now();
  const prevVersion = Number(currentSuunto.get('connVersion') ?? 0);
  const connVersion = prevVersion + 1;
  const gen = Number((await ref.get()).get('generation') ?? 1);
  const startMs = Date.parse('2024-03-11T06:30:00Z');
  const endMs = startMs + 64 * 60_000;
  await suuntoRef.set({
    provider: 'suunto', connVersion, providerUserId: null, tokens: null, scope: 'workout',
    status: 'ok', errorCode: null, connectedAt: now, lastSyncAt: now, lastAttemptAt: now, lastFullReconcileAt: now,
    initialDone: true, notBefore: now + 3 * 3_600_000, failures: 0, leaseUntil: 0, workouts: 1, days: 1,
    knownWorkoutIds: {}, sample: true,
  });
  if (existsSync(new URL('../lib/sources/store.js', import.meta.url))) {
    const { FirestoreMeta, GcsBlobs } = await import('../lib/store/firestore.js');
    const { putRecords, purgeProvider } = await import('../lib/sources/store.js');
    const sourceDeps = { meta: new FirestoreMeta(db), data: new GcsBlobs(getStorage().bucket(`${project}-data`)), now: () => now };
    if (prevVersion > 0) await purgeProvider(sourceDeps, uid, 'suunto', prevVersion);
    await putRecords(sourceDeps, {
      uid, provider: 'suunto', label: 'Suunto', connVersion, generation: gen,
      window: { start: Date.parse('2024-01-01T00:00:00Z'), end: now },
      days: [{
        day: '2024-03-11',
        m: {
          steps: 9840, hrvRmssd: 62, sleepAsleepMin: 435,
          suunto_daily_energy_kcal: 2410, suunto_recovery_balance_pct: 78,
        },
      }],
      workouts: [{
        providerId: 'sample-trail-1', s: startMs, e: endMs, actName: 'Running', sport: 'trail_running',
        dur: 3840, dist: 12400, en: 780, hrAvg: 155, hrMax: 179, tz: TZ,
        metrics: { suunto_ascent_m: 340, suunto_tss: 94.5, suunto_epoc: 112 },
      }],
    });
  }
}
const bucket = getStorage().bucket(`${project}-incoming`);
for (const lines of fixtures) {
  const gz = gzipSync(lines.map((line) => JSON.stringify(line)).join('\n'));
  const sha256 = createHash('sha256').update(gz).digest('hex');
  await bucket.file(`incoming/${uid}/${lines[0].batchId}.ndjson.gz`).save(gz, {
    resumable: false, contentType: 'application/gzip', metadata: { metadata: { schema: '1', sha256 } },
  });
}
console.log('Dedicated reviewer prepared with synthetic data. Wait for ingestion, verify OAuth and the review cases, then enter credentials only in secure review fields.');
