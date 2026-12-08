// Read-only: lists the dedicated reviewer account's stored Profile rows (id, source, day, batch) and its recent
// _events_profile batch outcomes, to explain which profile get_profile picks. Never prints birth dates or other values;
// only whether each row's birth date matches the reviewer fixture. Writes nothing.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { FirestoreMeta, GcsBlobs } from '../lib/store/firestore.js';
import { loadType } from '../lib/query/context.js';
import { withDuck } from '../lib/query/duck.js';
import { rows } from '../lib/query/common.js';
import { parseExtra } from '../lib/query/lookup.js';

const project = process.env.GCP_PROJECT_ID, uid = 'krok-reviewer-directory';
if (project !== 'krok-1d60a') throw new Error('Confirmed KROK project only.');
initializeApp({ projectId: project });
const db = getFirestore(), meta = new FirestoreMeta(db), storage = getStorage();
const q = { uid, meta, data: new GcsBlobs(storage.bucket(project + '-data')),
  incoming: new GcsBlobs(storage.bucket(project + '-incoming')), now: Date.now, tz: 'Europe/Berlin' };
const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
console.log('user: synthetic=%s categories=%j generation=%s', user.synthetic, user.categories, user.generation);
const day = (ms) => new Date(Number(ms)).toISOString().slice(0, 16);
await withDuck(async (c, dir) => {
  for (const keep of [true, false]) {
    const man = await loadType(c, dir, q, '_events_profile', 'all', 'ev', { what: 'raw', budget: { bytes: 0 }, keepVersions: keep });
    if (keep) console.log('manifest months: %j', Object.fromEntries(Object.entries(man?.files ?? {}).map(([k, v]) => [k, v.length])));
    const out = await rows(c, `SELECT id, src, bid, s, seq, batch, extra FROM ev WHERE agg = 'Profile' ORDER BY s DESC`);
    console.log(keep ? '\nall stored versions:' : '\nafter latest-version filter (what get_profile sees, newest first):');
    for (const r of out) {
      const p = parseExtra(r.extra);
      console.log('  id=%s src=%s bid=%s s=%s seq=%s batch=%s… dob=%s', r.id ?? '-', r.src ?? '-', r.bid ?? '-', day(r.s), r.seq,
        String(r.batch ?? '').slice(0, 8), typeof p.dob !== 'string' ? 'none' : p.dob === '1990-05-01' ? 'reviewer-fixture' : 'OTHER');
    }
  }
});
const snap = await db.collection(`users/${uid}/batches`).orderBy('at', 'desc').limit(300).get();
console.log('\nrecent batches that are profile or not published:');
for (const d of snap.docs) {
  const b = d.data();
  if (b.counts?.type === '_events_profile' || b.state !== 'published') console.log('  %s %s… state=%s type=%s detail=%s', day(b.at), d.id.slice(0, 8), b.state, b.counts?.type ?? '?', b.detail ?? '-');
}
