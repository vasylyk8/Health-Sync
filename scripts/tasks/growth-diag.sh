#!/usr/bin/env bash
# Read-only growth diagnostics (internal accounts excluded). Prints counts and per-person activity rows only, keyed by
# the same 8-character label as daily-report: no health values, names, emails or account IDs.
#   ACT   one row per person: tenure and distinct active days in the last 7/14/28 days and active weeks of the last 4
#   SYNC  sync outcomes of the last 30 days: by outcome, app version, duration, and how concentrated failures are
#   SETUP people whose data synced but who never connected an assistant: age, app version, setup screens seen
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { createHash } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const TZ = process.env.REPORT_TZ || "America/Toronto";
const DAY = 86400000, now = Date.now();
const dkey = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
const label = (u) => createHash("sha256").update(u).digest("hex").slice(0, 8);
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const all = (await db.collection("users").select("analytics", "deleting", "connections").get()).docs.filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")));
const real = new Set(all.map((d) => d.id));
const since = (a) => !a || a.restoredAt !== undefined ? NaN : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));

// ACT: an active day is a calendar day with at least one successful data-tool call.
const okDays = new Map();
for (const r of (await db.collection("accessLog").select("uid", "ok", "at").get()).docs) {
  if (!r.get("ok") || !real.has(r.get("uid"))) continue;
  const s = okDays.get(r.get("uid")) ?? new Set(); s.add(dkey(r.get("at"))); okDays.set(r.get("uid"), s);
}
const today = dkey(now), dayIndex = (k) => Math.round((Date.parse(today) - Date.parse(k)) / DAY);
for (const d of all) {
  const s = since(d.get("analytics")); if (!Number.isFinite(s)) continue;
  const idx = [...(okDays.get(d.id) ?? [])].map(dayIndex);
  const inLast = (n) => idx.filter((i) => i >= 0 && i < n).length;
  const weeks = [0, 1, 2, 3].filter((w) => idx.some((i) => i >= w * 7 && i < w * 7 + 7)).length;
  console.log("ACT " + JSON.stringify({ label: label(d.id), tenureDays: dayIndex(dkey(s)) + 1, everActiveDays: idx.length, d7: inLast(7), d14: inLast(14), d28: inLast(28), weeksOf4: weeks,
    activeBothLast2Weeks: idx.some((i) => i < 7) && idx.some((i) => i >= 7 && i < 14) }));
}

// SYNC: last 30 days of sync_finished events.
const ev = (await db.collection("productEvents").where("at", ">=", now - 30 * DAY).select("uid", "name", "outcome", "durationMs", "appVersion", "pendingBatches", "uploadedBatches").get()).docs
  .filter((e) => real.has(e.get("uid")) && e.get("name") === "sync_finished");
const tally = (f) => { const m = {}; for (const e of ev) { const k = f(e); m[k] = (m[k] ?? 0) + 1; } return m; };
const dur = (ms) => ms == null ? "unknown" : ms < 5000 ? "<5s" : ms < 30000 ? "5-30s" : ms < 120000 ? "30s-2m" : ms < 290000 ? "2-5m" : "5m+";
console.log("SYNC " + JSON.stringify({ events: ev.length, byOutcome: tally((e) => e.get("outcome") ?? "none") }));
console.log("SYNC " + JSON.stringify({ byVersionOutcome: tally((e) => (e.get("appVersion") ?? "?") + " " + (e.get("outcome") ?? "none")) }));
console.log("SYNC " + JSON.stringify({ byOutcomeDuration: tally((e) => (e.get("outcome") ?? "none") + " " + dur(e.get("durationMs"))) }));
console.log("SYNC " + JSON.stringify({ errorsWithPendingUploads: ev.filter((e) => e.get("outcome") === "error" && (e.get("pendingBatches") ?? 0) > 0).length, errorsThatStillUploaded: ev.filter((e) => e.get("outcome") === "error" && (e.get("uploadedBatches") ?? 0) > 0).length }));
const per = new Map(); for (const e of ev) { const p = per.get(e.get("uid")) ?? { ok: 0, error: 0, offline: 0 }; p[e.get("outcome") === "success" ? "ok" : e.get("outcome") === "offline" ? "offline" : "error"]++; per.set(e.get("uid"), p); }
for (const [uid, p] of [...per].sort((a, b) => b[1].error - a[1].error)) console.log("SYNC " + JSON.stringify({ label: label(uid), ...p }));

// SETUP: data synced but no assistant ever connected.
const screens = new Map();
for (const e of (await db.collection("productEvents").where("name", "==", "screen_viewed").select("uid", "screen").get()).docs) {
  const s = screens.get(e.get("uid")) ?? new Set(); s.add(e.get("screen")); screens.set(e.get("uid"), s);
}
let n = 0;
for (const d of all) {
  const a = d.get("analytics") ?? {};
  if (a.restoredAt !== undefined || !a.firstSyncReadyAt || a.assistantConnectedAt || Object.keys(d.get("connections") ?? {}).length) continue;
  n++;
  console.log("SETUP " + JSON.stringify({ label: label(d.id), daysSinceFirstOpen: a.firstOpenedAt ? Math.round((now - a.firstOpenedAt) / DAY) : null, daysSinceSyncReady: Math.round((now - a.firstSyncReadyAt) / DAY),
    appleLinked: !!a.appleLinkedAt, version: a.appVersion ?? null, channel: a.channel ?? null, screens: [...(screens.get(d.id) ?? [])].sort() }));
}
console.log("SETUP " + JSON.stringify({ syncedButNoAssistant: n }));
'
