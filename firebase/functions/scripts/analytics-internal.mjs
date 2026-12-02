// Lists KROK accounts for analytics (no ids, no health data) and marks the operator's own accounts as internal,
// so they are left out of every product number. Labels are the first 8 hex characters of sha256(uid): stable,
// not reversible, and never the id itself.
//   node scripts/analytics-internal.mjs list
//   node scripts/analytics-internal.mjs mark <label,label,...>     (sets analytics.internal = true)
//   node scripts/analytics-internal.mjs unmark <label,label,...>
import { createHash } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const projectId = process.env.GCP_PROJECT_ID;
if (!projectId) throw new Error('GCP_PROJECT_ID is required.');
initializeApp({ projectId });
const db = getFirestore();
const [mode = 'list', labelArg = ''] = process.argv.slice(2);

const label = (uid) => createHash('sha256').update(uid).digest('hex').slice(0, 8);
const day = (ms) => (typeof ms === 'number' ? new Date(ms).toISOString().slice(0, 10) : '-');
const builtIn = (uid) => /^krok-reviewer-/.test(uid) || /^synthetic-/.test(uid);
const since = (a) => {
  if (!a || a.restoredAt !== undefined) return null;
  const t = [a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === 'number');
  return t.length ? Math.min(...t) : null;
};

const snap = await db.collection('users').select('analytics', 'connections', 'createdAt', 'deleting', 'lastVisibleAt').get();
const rows = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));

if (mode === 'list') {
  const people = rows.filter((r) => !builtIn(r.uid) && !r.deleting && since(r.analytics) !== null)
    .sort((a, b) => since(a.analytics) - since(b.analytics));
  console.log(`${rows.length} account documents; ${people.length} people (Apple-linked or used an assistant), excluding review and monitor accounts.`);
  console.log('label     person since  first opened  last sync   last AI use  providers        channel     internal');
  for (const r of people) {
    const a = r.analytics ?? {};
    const conns = Object.entries(r.connections ?? {});
    const lastAi = Math.max(0, ...conns.map(([, c]) => c?.lastUsedAt ?? 0)) || undefined;
    console.log([label(r.uid).padEnd(9), day(since(a)).padEnd(13), day(a.firstOpenedAt).padEnd(13), day(r.lastVisibleAt ?? undefined).padEnd(11), day(lastAi).padEnd(12),
      (conns.map(([p]) => p).join(',') || '-').padEnd(16), (a.channel ?? '-').padEnd(11), a.internal === true ? 'yes' : ''].join(' '));
  }
  const installs = rows.filter((r) => !builtIn(r.uid) && since(r.analytics) === null);
  console.log(`\n${installs.length} install-only accounts (never signed in with Apple or used an assistant); ${installs.filter((r) => r.analytics?.restoredAt !== undefined).length} of them restored an existing account.`);
  console.log(`${rows.filter((r) => builtIn(r.uid)).length} review/monitor accounts (always internal).`);
} else if (mode === 'mark' || mode === 'unmark') {
  const wanted = new Set(labelArg.split(',').map((s) => s.trim()).filter(Boolean));
  if (!wanted.size) throw new Error('Give the labels to change, comma-separated.');
  const hits = rows.filter((r) => wanted.has(label(r.uid)));
  if (hits.length !== wanted.size) throw new Error(`Found ${hits.length} of ${wanted.size} labels; nothing changed.`);
  for (const r of hits) {
    await db.collection('users').doc(r.uid).update({ 'analytics.internal': mode === 'mark' ? true : FieldValue.delete() });
    console.log(`${label(r.uid)}: ${mode === 'mark' ? 'marked internal' : 'internal mark removed'}`);
  }
} else {
  throw new Error(`Unknown mode ${mode}`);
}
