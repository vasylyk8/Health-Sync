// Prints the latest stored-data snapshot from the analytics rollups: aggregate counts and bytes only.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const snap = await getFirestore().collection('analyticsRollups').orderBy('date', 'desc').limit(10).get();
const row = snap.docs.map((d) => d.data()).find((r) => r.stored);
if (!row) { console.log('No stored-data snapshot yet (the 03:07 UTC run writes it).'); process.exit(0); }
const s = row.stored;
const mb = (b) => `${(b / 1e6).toFixed(1)} MB`;
console.log(`Snapshot of ${new Date(s.asOf).toISOString()} (real people only, internal accounts excluded)`);
console.log(`accounts with data: ${s.accounts} (${s.people} people, ${s.nonPeopleWithData} install-only)`);
console.log(`stored: ${mb(s.bytes)} health records + ${mb(s.workoutRawBytes)} raw workout data (heart rate, routes) = ${mb(s.bytes + s.workoutRawBytes)}`);
console.log(`records received: ${s.recordsReceived} across ${s.types} data types`);
console.log(`synced (checked in the last 24h): ${s.fullySynced}, behind: ${s.catchingUp}, not syncing for 7+ days: ${s.notSyncing7d}`);
console.log(`past the one-year deletion date: ${s.pastDeletionDate}; internal accounts: ${s.internalAccounts}`);
console.log(`checks: ${(row.checks ?? []).join(', ') || 'none'}`);
