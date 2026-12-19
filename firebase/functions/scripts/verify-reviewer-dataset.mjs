// Read-only admin validation of synthetic reviewer data, independent of login.
// This is not an OAuth/MCP/host test and never claims to bypass the provider blocker.
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { FirestoreMeta, GcsBlobs } from '../lib/store/firestore.js';
import * as workouts from '../lib/query/workouts.js';
import * as health from '../lib/query/health.js';
import * as plans from '../lib/query/plans.js';
import * as intervals from '../lib/query/intervals.js';
import { FirestorePlanStore } from '../lib/finalsurge/store.js';

const project = process.env.GCP_PROJECT_ID, uid = process.env.KROK_REVIEWER_UID;
assert.equal(project, 'krok-1d60a'); assert.equal(uid, 'krok-reviewer-directory');
initializeApp({ projectId: project });
const meta = new FirestoreMeta(getFirestore());
const storage = getStorage();
const q = { uid, meta, data: new GcsBlobs(storage.bucket(project + '-data')),
  incoming: new GcsBlobs(storage.bucket(project + '-incoming')), now: Date.now, tz: 'Europe/Berlin',
  plans: new FirestorePlanStore(getFirestore()), planOffered: true };
const outcomes = [];
let current = 'dedicated account guards';
try {
  assert.equal((await meta.getUser(uid))?.synthetic, true);
  assert.equal((await getAuth().getUser(uid)).customClaims?.krokReviewer, true);
  current = 'fixture ingestion';
  const required = ['HKWorkoutTypeIdentifier', '_daily', '_hourly', '_events_nutrition', '_events_profile'];
  for (let attempt = 0; attempt < 30; attempt++) {
    const manifests = await Promise.all(required.map((type) => meta.getManifest(uid, type)));
    if (manifests.every(Boolean)) break;
    assert(attempt < 29, 'all fixture manifests required');
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  const dates = { start_date: '2024-03-01', end_date: '2024-03-07', timezone: 'Europe/Berlin' };
  const discovery = await workouts.getWorkouts(q, { start_date: '2024-01-01', end_date: '2024-01-07', timezone: q.tz });
  const run = discovery.workouts.find((w) => w.distance_km === 5 && w.raw_data === 'complete');
  assert(run && run.duration_min === 30);
  const workout_id = run.id;
  const cases = [
    ['get_workouts', workouts.getWorkouts, dates], ['get_workout', workouts.getWorkout, { workout_id }],
    ['get_workout_series', workouts.getWorkoutSeries, { workout_id, stream: 'HeartRate', max_points: 30 }],
    ['get_workout_route', workouts.getWorkoutRoute, { workout_id, max_points: 50 }],
    ['workout_hr_zones', workouts.workoutHrZones, { workout_id, max_hr: 200 }],
    ['workout_splits', workouts.workoutSplits, { workout_id, unit: 'km' }],
    ['workout_hr_drift', workouts.workoutHrDrift, { workout_id }],
    ['workout_best_efforts', workouts.workoutBestEfforts, { workout_id, distances_m: [1000, 3000] }],
    ['workout_elevation', workouts.workoutElevation, { workout_id }],
    ['get_daily_context', health.getDailyContext, dates],
    ['get_hourly_series', health.getHourlySeries, { ...dates, series: 'HeartRate' }],
    ['get_recovery', health.getRecovery, { date: '2024-03-07', timezone: q.tz }],
    ['get_training_load', health.getTrainingLoad, { end_date: '2024-03-07', days: 14, max_hr: 200 }],
    ['get_nutrition_log', health.getNutritionLog, dates], ['get_profile', health.getProfile, {}],
    ['get_planned_workouts', plans.getPlannedWorkouts, { start_date: '2024-01-01', end_date: '2024-01-07' }],
    ['compare_plan_to_actual', plans.comparePlanToActual, { start_date: '2024-01-01', end_date: '2024-01-07', timezone: 'Europe/Berlin' }],
    ['compare_workout_intervals', intervals.compareWorkoutIntervals, { workout_id, timezone: 'Europe/Berlin' }],
  ];
  for (const [name, fn, args] of cases) {
    current = name;
    const data = await fn(q, args);
    assert.equal(typeof data.complete, 'boolean');
    if (name === 'workout_splits') assert.equal(data.splits.filter((s) => s.moving_seconds === 360).length, 5);
    if (name === 'get_workout_route') { assert.equal(data.trimmed_ends, true); assert(data.returned > 10); }
    if (name === 'get_workout_series') { assert(data.points.some((p) => p[1] === 140)); assert(data.points.some((p) => p[1] === 150)); }
    if (name === 'get_daily_context') assert.equal(data.days[0].steps, 10000);
    if (name === 'get_nutrition_log') assert.equal(data.count, 7);
    if (name === 'get_profile') assert.equal(data.profile.dob, '1990-05-01');
    if (name === 'get_planned_workouts') { assert.equal(data.count, 5); assert(data.planned_workouts.some((p) => p.steps?.length === 3)); }
    if (name === 'compare_plan_to_actual') { assert.equal(data.days.find((d) => d.date === '2024-01-01')?.match, 'matched'); assert.equal(data.days.find((d) => d.date === '2024-01-03')?.match, 'no_recorded_workout'); }
    if (name === 'compare_workout_intervals') { console.log('DIAG intervals (synthetic): status=' + data.status + ' count=' + data.intervals?.length + ' within_target=' + data.summary?.avg_hr_within_target + ' keys=' + Object.keys(data).join(',')); assert.equal(data.status, 'aligned'); assert.equal(data.intervals.length, 3); assert.equal(data.summary.avg_hr_within_target, 2); }
    outcomes.push({ check: name, status: 'passed' });
    console.log('PASS: synthetic production dataset query ' + name);
  }
  const c2Doc = await db.doc(`users/${uid}/integrations/concept2`).get();
  if (c2Doc.exists && c2Doc.get('sample') === true) {
    current = 'concept2_sample';
    const c2List = await workouts.getWorkouts(q, { start_date: '2024-03-05', end_date: '2024-03-07', activity: 'rowing' });
    assert(c2List.workouts.some((w) => w.id === 'concept2:sample-row-1' && w.source === 'Concept2'));
    const c2Detail = await workouts.getWorkout(q, { workout_id: 'concept2:sample-row-1' });
    assert.equal(c2Detail.service_summary?.laps?.length, 2);
    assert.equal(c2Detail.service_summary?.service_metrics?.stroke_rate_spm, 25);
    outcomes.push({ check: 'concept2_sample', status: 'passed' });
    console.log('PASS: synthetic production dataset query concept2_sample');
  }
  const wtDoc = await db.doc(`users/${uid}/integrations/withings`).get();
  if (wtDoc.exists && wtDoc.get('sample') === true) {
    current = 'withings_sample';
    const wtDaily = await health.getDailyContext(q, { start_date: '2024-03-06', end_date: '2024-03-08' });
    assert(wtDaily.other_sources?.some((s) => s.source === 'Withings' && s.days?.some((d) => d.date === '2024-03-07' && d.bodyMassKg === 71.4)));
    const wtList = await workouts.getWorkouts(q, { start_date: '2024-03-06', end_date: '2024-03-08', activity: 'walking' });
    assert(wtList.workouts.some((w) => w.id === 'withings:sample-walk-1' && w.source === 'Withings'));
    outcomes.push({ check: 'withings_sample', status: 'passed' });
    console.log('PASS: synthetic production dataset query withings_sample');
  }
  const whDoc = await db.doc(`users/${uid}/integrations/wahoo`).get();
  if (whDoc.exists && whDoc.get('sample') === true) {
    current = 'wahoo_sample';
    const whDaily = await health.getDailyContext(q, { start_date: '2024-03-07', end_date: '2024-03-09' });
    assert(whDaily.other_sources?.some((s) => s.source === 'Wahoo' && s.days?.some((d) => d.date === '2024-03-08' && d.wahoo_ftp_w === 265)));
    const whList = await workouts.getWorkouts(q, { start_date: '2024-03-07', end_date: '2024-03-09', activity: 'cycling' });
    assert(whList.workouts.some((w) => w.id === 'wahoo:sample-ride-1' && w.source === 'Wahoo'));
    outcomes.push({ check: 'wahoo_sample', status: 'passed' });
    console.log('PASS: synthetic production dataset query wahoo_sample');
  }
  const gmnDoc = await db.doc(`users/${uid}/integrations/garmin`).get();
  if (gmnDoc.exists && gmnDoc.get('sample') === true) {
    current = 'garmin_sample';
    const gmnDaily = await health.getDailyContext(q, { start_date: '2024-03-08', end_date: '2024-03-10' });
    assert(gmnDaily.other_sources?.some((s) => s.source === 'Garmin Connect' && s.days?.some((d) => d.date === '2024-03-09' && d.hrvRmssd === 58)));
    const gmnList = await workouts.getWorkouts(q, { start_date: '2024-03-08', end_date: '2024-03-10', activity: 'running' });
    assert(gmnList.workouts.some((w) => w.id === 'garmin:sample-run-1' && w.source === 'Garmin Connect'));
    outcomes.push({ check: 'garmin_sample', status: 'passed' });
    console.log('PASS: synthetic production dataset query garmin_sample');
  }
  const suuntoDoc = await db.doc(`users/${uid}/integrations/suunto`).get();
  if (suuntoDoc.exists && suuntoDoc.get('sample') === true) {
    current = 'suunto_sample';
    const suDaily = await health.getDailyContext(q, { start_date: '2024-03-10', end_date: '2024-03-12' });
    assert(suDaily.other_sources?.some((s) => s.source === 'Suunto' && s.days?.some((d) => d.date === '2024-03-11' && d.hrvRmssd === 62)));
    const suList = await workouts.getWorkouts(q, { start_date: '2024-03-10', end_date: '2024-03-12', activity: 'running' });
    assert(suList.workouts.some((w) => w.id === 'suunto:sample-trail-1' && w.source === 'Suunto'));
    outcomes.push({ check: 'suunto_sample', status: 'passed' });
    console.log('PASS: synthetic production dataset query suunto_sample');
  }
} catch {
  outcomes.push({ check: current, status: 'failed' });
  console.error('FAIL: synthetic dataset ' + current + ' (values withheld)');
  process.exitCode = 1;
} finally {
  writeFileSync('/tmp/krok-reviewer-dataset-verification.json', JSON.stringify({ checkedAt: new Date().toISOString(),
    syntheticOnly: true, mode: 'read-only admin queries; not OAuth/MCP/host execution', outcomes }, null, 2));
}
