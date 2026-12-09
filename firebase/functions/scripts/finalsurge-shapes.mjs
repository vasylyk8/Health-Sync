// Read-only: shows the SHAPE of what Final Surge sent for the listed test accounts (field names, value types, counts),
// so the plan reader can be finished against real data. Never prints a value, a date, a name, a note or an id.
//   FINAL_SURGE_TESTERS=<label,label> node scripts/finalsurge-shapes.mjs
import { createHash } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const projectId = process.env.GCP_PROJECT_ID;
if (!projectId) throw new Error('GCP_PROJECT_ID is required.');
const labels = (process.env.FINAL_SURGE_TESTERS || 'be6b008f').split(',').map((s) => s.trim()).filter(Boolean);
initializeApp({ projectId });
const db = getFirestore();
const label = (uid) => createHash('sha256').update(uid).digest('hex').slice(0, 8);

/** path -> { types: Set, count } ; arrays are walked as path[] */
function walk(v, path, out) {
  const type = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  const e = out.get(path) ?? { types: new Set(), count: 0 };
  e.types.add(type); e.count++;
  out.set(path, e);
  if (type === 'array') for (const x of v.slice(0, 50)) walk(x, `${path}[]`, out);
  if (type === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, out);
}
const print = (title, shapes) => {
  console.log(`  ${title}`);
  for (const [p, e] of [...shapes.entries()].sort(([a], [b]) => a.localeCompare(b))) console.log(`    ${p || '(root)'}  ${[...e.types].join('|')}  x${e.count}`);
};

// Same query (and composite index) as the sync scheduler; notBefore is always a number.
const snap = await db.collectionGroup('integrations').where('provider', '==', 'finalsurge').where('notBefore', '<=', Number.MAX_SAFE_INTEGER).get();
console.log(`${snap.size} Final Surge connection(s); showing labels ${labels.join(', ')}`);
for (const doc of snap.docs) {
  const uid = doc.ref.parent.parent.id;
  if (!labels.includes(label(uid))) continue;
  const c = doc.data();
  console.log(`\naccount ${label(uid)}: status=${c.status} error=${c.errorCode ?? '-'} planned=${c.planned} initialDone=${c.initialDone} failures=${c.failures} shareWithAI=${c.shareWithAI} lastSync=${c.lastSyncAt ? new Date(c.lastSyncAt).toISOString().slice(0, 16) : '-'}`);
  const plans = await db.collection(`users/${uid}/plannedWorkouts`).get();
  const rows = new Map(), steps = new Map();
  let withSteps = 0, edited = 0;
  for (const p of plans.docs) {
    const d = p.data();
    walk(JSON.parse(d.rowJson), '', rows);
    if (d.stepsJson) { withSteps++; walk(JSON.parse(d.stepsJson), '', steps); }
    if (d.history?.length) edited++;
  }
  console.log(`  ${plans.size} workouts, ${withSteps} with step detail, ${edited} edited since first seen`);
  print('list row fields:', rows);
  print('step detail fields:', steps);
}

// Which list fields differ between a workout's current and previous stored version (names and counts only).
for (const doc of snap.docs) {
  const uid = doc.ref.parent.parent.id;
  if (!labels.includes(label(uid))) continue;
  const plans = await db.collection(`users/${uid}/plannedWorkouts`).get();
  const diff = new Map();
  const flat = (v, path, out) => {
    if (v !== null && typeof v === 'object') { for (const [k, x] of Object.entries(v)) flat(x, path ? `${path}.${Array.isArray(v) ? '[]' : k}` : k, out); }
    else out.push([path, JSON.stringify(v)]);
    return out;
  };
  for (const p of plans.docs) {
    const d = p.data();
    if (!d.history?.length) continue;
    const a = new Map(flat(JSON.parse(d.rowJson), '', []).map(([k, v], i) => [`${k}#${i}`, v]));
    const b = new Map(flat(JSON.parse(d.history[0].rowJson), '', []).map(([k, v], i) => [`${k}#${i}`, v]));
    const changed = new Set();
    for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) changed.add(k.replace(/#\d+$/, ''));
    for (const k of changed) diff.set(k, (diff.get(k) ?? 0) + 1);
  }
  console.log(`\naccount ${label(uid)}: list fields that changed between stored versions`);
  for (const [k, n] of [...diff.entries()].sort((x, y) => y[1] - x[1])) console.log(`    ${k}  x${n}`);
}

// Formats, not values: the distinct words of category fields (units, step kinds, target kinds), and the digit pattern
// of number-like strings (every digit shown as 9), so the plan reader can interpret them. No free text, no numbers.
const ENUMS = new Set(['activity_type_name', 'activity_sub_type_name', 'amount_type', 'planned_amount_type', 'speed_type', 'pace_display_type',
  'elevation_gain_type', 'durationType', 'distUnit', 'intensity', 'type', 'targetType', 'targetOption', 'target', 'sport', 'workout_status_text', 'planned_pace_low_type']);
const PATTERNS = new Set(['duration', 'targetLow', 'targetHigh', 'workout_time', 'workout_date', 'planned_duration', 'planned_amount', 'durationDist', 'repeats', 'zone', 'time_timer', 'pace_display']);
for (const doc of snap.docs) {
  const uid = doc.ref.parent.parent.id;
  if (!labels.includes(label(uid))) continue;
  const plans = await db.collection(`users/${uid}/plannedWorkouts`).get();
  const seen = new Map();
  const add = (path, v) => { const s = seen.get(path) ?? new Map(); s.set(v, (s.get(v) ?? 0) + 1); seen.set(path, s); };
  const visit = (v, path) => {
    if (Array.isArray(v)) return v.forEach((x) => visit(x, `${path}[]`));
    if (v && typeof v === 'object') return Object.entries(v).forEach(([k, x]) => visit(x, path ? `${path}.${k}` : k));
    const key = path.split('.').pop().replace(/\[\]$/, '');
    if (v === null || v === undefined) return;
    if (ENUMS.has(key)) add(path, /^[A-Za-z][A-Za-z _/-]{0,30}$/.test(String(v)) ? String(v) : '(other)');
    else if (PATTERNS.has(key)) add(path, `${typeof v}:${String(v).replace(/\d/g, '9').replace(/[A-Za-z]/g, 'a').slice(0, 30)}`);
  };
  for (const p of plans.docs) { const d = p.data(); visit(JSON.parse(d.rowJson), ''); if (d.stepsJson) visit(JSON.parse(d.stepsJson), 'steps'); }
  console.log(`\naccount ${label(uid)}: formats`);
  for (const [p, s] of [...seen.entries()].sort()) console.log(`    ${p}  ${[...s.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([v, n]) => `${v}×${n}`).join(' | ')}`);
}
