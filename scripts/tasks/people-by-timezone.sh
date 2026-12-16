#!/usr/bin/env bash
# Read-only: how many people (Apple-linked or using an assistant; internal accounts excluded) are in each phone time
# zone, plus sign-up days. Counts only: no ids, no labels, no health data.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const docs = (await getFirestore().collection("users").select("analytics", "tz", "deleting", "insights").get()).docs;
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const since = (a) => !a || a.restoredAt !== undefined ? null : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));
const people = docs.filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))));
const tally = (f) => Object.entries(people.reduce((m, d) => { const k = f(d); m[k] = (m[k] ?? 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
console.log(`${people.length} people`);
console.log("\nBy phone time zone:"); for (const [k, n] of tally((d) => (d.get("tz") === "Europe/Kiev" ? "Europe/Kyiv" : d.get("tz")) ?? "unknown")) console.log(`  ${String(n).padStart(3)}  ${k}`);
console.log("\nBy sign-up day (UTC):"); for (const [k, n] of tally((d) => new Date(since(d.get("analytics"))).toISOString().slice(0, 10)).sort()) console.log(`  ${k}  ${n}`);
console.log("\nShare-data answer:"); for (const [k, n] of tally((d) => { const i = d.get("insights"); return i?.on ? "yes" : i?.declines ? "not now" : "not asked yet"; })) console.log(`  ${String(n).padStart(3)}  ${k}`);
'
