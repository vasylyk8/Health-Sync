#!/usr/bin/env bash
# Read-only: one row per person (internal accounts excluded) with NON-health account data only: label (sha256 prefix,
# not the id), sign-up day, phone time zone, first app version and channel, assistants, AI requests in the last 28
# days, last AI use, share-data answer, iOS version. Never age, sex, topics or any Health value.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { createHash } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const day = (t) => (typeof t === "number" && t > 0 ? new Date(t).toISOString().slice(0, 10) : "-");
const label = (u) => createHash("sha256").update(u).digest("hex").slice(0, 8);
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const since = (a) => !a || a.restoredAt !== undefined ? NaN : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));
const docs = (await db.collection("users").select("analytics", "tz", "deleting", "insights", "connections").get()).docs
  .filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))))
  .sort((a, b) => since(a.get("analytics")) - since(b.get("analytics")));
const cutoff = Date.now() - 28 * 86400000;
const calls = new Map();
for (const r of (await db.collection("accessLog").where("at", ">=", cutoff).select("uid", "ok").get()).docs) if (r.get("ok")) calls.set(r.get("uid"), (calls.get(r.get("uid")) ?? 0) + 1);
console.log("#  label     signed up   time zone            app    channel     AI        requests28d  last AI use  share-data     iOS");
docs.forEach((d, i) => {
  const a = d.get("analytics") ?? {}, ins = d.get("insights"), conns = d.get("connections") ?? {};
  const lastAi = Math.max(0, ...Object.values(conns).map((c) => c?.lastUsedAt ?? 0));
  const share = ins?.on ? "yes" : ins?.declines ? "not now" : "not asked yet";
  console.log([String(i + 1).padStart(2), label(d.id).padEnd(9), day(since(a)).padEnd(11), String(d.get("tz") ?? "-").padEnd(20), String(a.appVersion ?? "-").padEnd(6), String(a.channel ?? "unknown").padEnd(11), (Object.keys(conns).join(",") || "-").padEnd(9), String(calls.get(d.id) ?? 0).padEnd(12), day(lastAi).padEnd(12), share.padEnd(14), String(a.device?.osMajor ?? "-")].join(" "));
});
'
