#!/usr/bin/env bash
# Read-only AI tool health (internal accounts excluded). Prints counts, error codes and timings per tool, keyed by the same
# 8-character label as daily-report: no health values, names, emails or account IDs.
#   TOOL  per tool: calls, people, failures by code, completeness, timing percentiles (ms)
#   DAY   per tool and day: calls, failures by code, median and slowest-1-in-20 timing
#   FAIL  one row per failed call of get_recovery / get_planned_workouts: day, person label, code, ms, tenure in days
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { createHash } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const label = (u) => createHash("sha256").update(u).digest("hex").slice(0, 8);
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const users = new Map((await db.collection("users").select("analytics", "deleting").get()).docs.filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics"))).map((d) => [d.id, d.get("analytics")]));
const pct = (a, p) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] : null;
const tools = new Map(), days = new Map();
const bump = (m, k) => { let v = m.get(k); if (!v) m.set(k, v = { calls: 0, people: new Set(), codes: {}, incomplete: 0, ms: [] }); return v; };
const dk = (t) => new Date(t).toISOString().slice(0, 10);
for (const r of (await db.collection("accessLog").select("uid", "tool", "ok", "ms", "at", "error", "complete", "reason").get()).docs) {
  const uid = r.get("uid"); if (!users.has(uid)) continue;
  const tool = r.get("tool"), ok = r.get("ok"), ms = r.get("ms"), at = r.get("at");
  for (const v of [bump(tools, tool), bump(days, tool + " " + dk(at))]) {
    v.calls++; v.people.add(uid); if (typeof ms === "number") v.ms.push(ms);
    if (!ok) v.codes[r.get("error") ?? "not_recorded"] = (v.codes[r.get("error") ?? "not_recorded"] ?? 0) + 1;
    if (r.get("complete") === false) v.incomplete++;
  }
  if (!ok && ["get_recovery", "get_planned_workouts"].includes(tool)) {
    const a = users.get(uid); const s = a?.assistantConnectedAt ?? a?.appleLinkedAt;
    console.log("FAIL " + JSON.stringify({ tool, day: dk(at), label: label(uid), code: r.get("error") ?? "not_recorded", ms: ms ?? null, tenureDays: typeof s === "number" ? Math.floor((at - s) / 86400000) : null }));
  }
}
for (const [k, v] of tools) console.log("TOOL " + JSON.stringify({ tool: k, calls: v.calls, people: v.people.size, codes: v.codes, incomplete: v.incomplete, p50: pct(v.ms, 0.5), p95: pct(v.ms, 0.95), p99: pct(v.ms, 0.99) }));
for (const [k, v] of [...days].sort()) if (/^(get_recovery|get_planned_workouts|get_daily_context|get_profile) /.test(k)) console.log("DAY " + JSON.stringify({ key: k, calls: v.calls, codes: v.codes, p50: pct(v.ms, 0.5), p95: pct(v.ms, 0.95) }));
'
