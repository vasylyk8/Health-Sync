// KROK's side of the weekly usage cross-check: prints JSON with KROK's own numbers and independent counts
// from Firebase Authentication. Counts only; no ids, no health data.
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const projectId = process.env.GCP_PROJECT_ID;
if (!projectId) throw new Error('GCP_PROJECT_ID is required.');
initializeApp({ projectId });
const db = getFirestore();
const DAY = 86_400_000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const today = Date.parse(`${day(Date.now())}T00:00:00Z`);
const from = day(today - 7 * DAY), to = day(today - DAY);

const builtIn = (uid) => /^krok-reviewer-/.test(uid) || /^synthetic-/.test(uid);
const internal = (uid, a) => builtIn(uid) || a?.internal === true || a?.channel === 'debug';
const isPerson = (a) => !!a && a.restoredAt === undefined && [a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].some((t) => typeof t === 'number');

const [rollSnap, latestSnap, userSnap] = await Promise.all([
  db.collection('analyticsRollups').where('date', '>=', from).where('date', '<=', to).get(),
  db.collection('analyticsRollups').orderBy('date', 'desc').limit(1).get(),
  db.collection('users').select('analytics', 'deleting').get(),
]);
const rolls = rollSnap.docs.map((d) => d.data());
const installs = {};
for (const r of rolls) for (const [c, counts] of Object.entries(r.cohort?.byChannel ?? {})) installs[c] = (installs[c] ?? 0) + (counts.first_opened ?? 0);
const users = new Map(userSnap.docs.map((d) => [d.id, d.data()]));
const people = [...users].filter(([uid, u]) => !u.deleting && !internal(uid, u.analytics) && isPerson(u.analytics));

// Firebase Authentication is an independent record of accounts.
const auth = { total: 0, anonymousOnly: 0, apple: 0, password: 0, appleReal: 0, appleRealWithoutKrokLink: 0, appleRealWithoutUserDoc: 0 };
let page;
do {
  const res = await getAuth().listUsers(1000, page);
  for (const u of res.users) {
    auth.total++;
    const providers = u.providerData.map((p) => p.providerId);
    if (providers.includes('apple.com')) {
      auth.apple++;
      const doc = users.get(u.uid);
      if (!doc) { auth.appleRealWithoutUserDoc++; continue; }
      if (doc.deleting || internal(u.uid, doc.analytics)) continue;
      auth.appleReal++;
      if (doc.analytics?.appleLinkedAt === undefined) auth.appleRealWithoutKrokLink++;
    } else if (providers.includes('password')) auth.password++;
    else if (!providers.length) auth.anonymousOnly++;
  }
  page = res.pageToken;
} while (page);

const latest = latestSnap.docs[0]?.data();
const problems = rolls.flatMap((r) => (r.checks ?? []).map((check) => ({ date: r.date, check })));
process.stdout.write(JSON.stringify({
  period: { from, to },
  rollupFreshHours: latest ? (Date.now() - latest.generatedAt) / 3_600_000 : null,
  daysWithNewCounting: rolls.filter((r) => (r.version ?? 1) >= 2).length,
  daysInPeriod: rolls.length,
  krok: {
    installsByChannel: installs,
    newPeople: rolls.reduce((n, r) => n + (r.people?.new ?? 0), 0),
    peopleAllTime: people.length,
    peopleAppleLinked: people.filter(([, u]) => u.analytics?.appleLinkedAt !== undefined).length,
    activePeople28d: latest?.people?.active28d ?? null,
  },
  auth,
  problems,
}) + '\n');
