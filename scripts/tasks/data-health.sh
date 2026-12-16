#!/usr/bin/env bash
# Read-only: why AI answers fail or come back "incomplete", per person (internal accounts excluded). Prints counts,
# sync timestamps and sync-state flags only: never Health values, question topics, tool arguments, ids or emails.
# People are numbered in sign-up order (same order as daily-report) and shown by a sha256 label prefix.
source "$(dirname "$0")/lib.sh"
DAYS="${DAYS:-14}"
step "server errors from AI requests (last ${DAYS} days; tool name and error code only)"
gcloud logging read 'jsonPayload.message="tool failed"' --freshness="${DAYS}d" --limit=200 \
  --format='value(timestamp,jsonPayload.tool,jsonPayload.code)' || true
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
DAYS="$DAYS" node --input-type=module -e '
import { createHash } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const H = 3600000, DAY = 24 * H, now = Date.now(), start = now - Number(process.env.DAYS) * DAY;
const label = (u) => createHash("sha256").update(u).digest("hex").slice(0, 8);
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const since = (a) => !a || a.restoredAt !== undefined ? NaN : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));
const people = (await db.collection("users").select("analytics", "deleting", "categories").get()).docs
  .filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))))
  .sort((a, b) => since(a.get("analytics")) - since(b.get("analytics")));
const access = (await db.collection("accessLog").where("at", ">=", start).select("uid", "at", "ok", "ms", "complete", "tool", "reason").get()).docs.map((d) => d.data());
const age = (t) => (typeof t === "number" && t > 0 ? Math.round((now - t) / H) + "h" : "never");
const yr = (t) => (typeof t === "number" ? (t === 0 ? "start" : new Date(t).toISOString().slice(0, 7)) : "-");
const short = { HKWorkoutTypeIdentifier: "workouts", _daily: "daily", _hourly: "hourly", _wstream: "wstream", _daily_nutrition: "nutri", _daily_cycle: "cycle", _events_nutrition: "nutriEv", _events_profile: "profile" };
const agg = { failByTool: {}, incByTool: {}, incByReason: {}, failMs: [], incStale: 0, incFresh: 0 };
console.log("\n==> per person (calls/failed/incomplete in the last " + process.env.DAYS + " days; incomplete split by whether the phone had uploaded anything in the 24h before)");
let i = 0;
for (const d of people) {
  i++;
  const uid = d.id;
  const mine = access.filter((r) => r.uid === uid).sort((a, b) => a.at - b.at);
  const batches = (await db.collection("users").doc(uid).collection("batches").where("at", ">=", start - 30 * DAY).select("at", "state").get()).docs.map((b) => b.data()).sort((a, b) => a.at - b.at);
  const types = (await db.collection("users").doc(uid).collection("types").get()).docs.map((t) => t.data());
  let incStale = 0, incFresh = 0;
  const fails = [];
  for (const r of mine) {
    if (!r.ok) { fails.push(new Date(r.at).toISOString().slice(5, 13) + "Z " + Math.round((r.ms ?? 0) / 1000) + "s"); agg.failByTool[r.tool] = (agg.failByTool[r.tool] ?? 0) + 1; agg.failMs.push(Math.round((r.ms ?? 0) / 1000)); continue; }
    if (r.complete !== false) continue;
    agg.incByTool[r.tool] = (agg.incByTool[r.tool] ?? 0) + 1;
    agg.incByReason[r.reason ?? "not recorded (before this was logged)"] = (agg.incByReason[r.reason ?? "not recorded (before this was logged)"] ?? 0) + 1;
    const last = batches.filter((b) => b.at <= r.at).pop();
    if (!last || r.at - last.at > DAY) { incStale++; agg.incStale++; } else { incFresh++; agg.incFresh++; }
  }
  const states = {};
  for (const b of batches) if (b.at >= start) states[b.state ?? "pending"] = (states[b.state ?? "pending"] ?? 0) + 1;
  const lastUpload = batches.length ? batches[batches.length - 1].at : null;
  console.log(`#${i} ${label(uid)}  calls ${mine.length}  failed ${fails.length}  incomplete ${incStale + incFresh} (stale ${incStale}, fresh ${incFresh})  uploads ${JSON.stringify(states)}  last upload ${age(lastUpload)} ago  categories ${(d.get("categories") ?? ["default"]).join(",")}`);
  if (fails.length) console.log("     failures: " + fails.join(" | "));
  for (const t of types.sort((a, b) => String(a.type).localeCompare(String(b.type)))) {
    const c = t.coverage ?? {}, iv = (c.intervals ?? []).map((x) => Array.isArray(x) ? x : [x.s, x.e]), sv = (c.statsIntervals ?? []).map((x) => Array.isArray(x) ? x : [x.s, x.e]);
    console.log(`     ${String(short[t.type] ?? t.type).padEnd(9)} checked ${age(c.checkedAt).padEnd(6)} caughtUp ${c.caughtUp ? "yes" : "NO "}  synced ranges ${iv.length} (from ${yr(iv[0]?.[0])})  stats ranges ${sv.length} (from ${yr(sv[0]?.[0])}, to ${age(sv[sv.length - 1]?.[1])} ago)  reconcile ${t.reconcileId ? "running" : "-"}`);
  }
}
console.log("\n==> all people: failed calls by tool " + JSON.stringify(agg.failByTool));
console.log("    failed call durations (s): " + agg.failMs.sort((a, b) => a - b).join(","));
console.log("    incomplete calls by tool " + JSON.stringify(agg.incByTool));
console.log("    incomplete calls by reason " + JSON.stringify(agg.incByReason));
console.log("    incomplete with no upload in prior 24h: " + agg.incStale + ", with a recent upload: " + agg.incFresh);
'
