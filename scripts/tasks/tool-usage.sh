#!/usr/bin/env bash
# Read-only: which KROK data tools real people's AI assistants called, per day for the last 2 UTC days (counts only;
# no arguments, no results, no ids). Internal accounts (operator, reviewers, monitor, debug builds) are left out.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const DAY = 86400000, start = Math.floor(Date.now() / DAY) * DAY - DAY;
const users = new Map((await db.collection("users").select("analytics").get()).docs.map((d) => [d.id, d.get("analytics") ?? {}]));
const internal = (uid) => /^(krok-reviewer-|synthetic-)/.test(uid) || users.get(uid)?.internal === true || users.get(uid)?.channel === "debug" || !users.has(uid);
const rows = (await db.collection("accessLog").where("at", ">=", start).get()).docs.map((d) => d.data()).filter((r) => !internal(r.uid));
const byDay = {};
for (const r of rows) { const day = new Date(r.at).toISOString().slice(0, 10); const t = (byDay[day] ??= {}); t[r.tool] = (t[r.tool] ?? 0) + 1; }
for (const [day, tools] of Object.entries(byDay).sort()) {
  console.log(day + ": " + Object.values(tools).reduce((a, b) => a + b, 0) + " calls");
  for (const [tool, n] of Object.entries(tools).sort((a, b) => b[1] - a[1])) console.log("  " + String(n).padStart(4) + "  " + tool);
}
if (!rows.length) console.log("no calls from real people since " + new Date(start).toISOString().slice(0, 10));
'
