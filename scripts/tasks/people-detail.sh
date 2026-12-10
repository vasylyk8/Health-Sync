#!/usr/bin/env bash
# Read-only: per person who has NOT said yes to "Help us build a better KROK" (internal accounts excluded), NON-health
# account and usage facts only: engagement, failures, sync recency, time to first question, notifications answer,
# Final Surge connected, stored size. Never age, sex, question topics or Health values.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { createHash } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const DAY = 86400000, now = Date.now(), cutoff = now - 28 * DAY;
const day = (t) => (typeof t === "number" && t > 0 ? new Date(t).toISOString().slice(5, 10) : "-");
const label = (u) => createHash("sha256").update(u).digest("hex").slice(0, 8);
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const since = (a) => !a || a.restoredAt !== undefined ? NaN : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));
const users = (await db.collection("users").select("analytics", "tz", "deleting", "insights", "lastVisibleAt").get()).docs
  .filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))) && d.get("insights.on") !== true)
  .sort((a, b) => since(a.get("analytics")) - since(b.get("analytics")));
const rows = new Map();
for (const r of (await db.collection("accessLog").where("at", ">=", cutoff).select("uid", "ok", "at", "complete").get()).docs) {
  const u = r.get("uid"); const list = rows.get(u) ?? []; list.push({ at: r.get("at"), ok: r.get("ok"), complete: r.get("complete") }); rows.set(u, list);
}
const notif = new Map();
for (const e of (await db.collection("productEvents").where("name", "==", "notifications_answered").get()).docs) notif.set(e.get("uid"), e.get("answer"));
const fs = new Set((await db.collectionGroup("integrations").get()).docs.filter((d) => d.id === "finalsurge").map((d) => d.ref.parent.parent.id));
console.log("#  label     tz                  qs  days  fail  noData  lastSync  1stQ(h)  notif     FS   storedMB");
for (const [i, d] of users.entries()) {
  const r = (rows.get(d.id) ?? []).sort((a, b) => a.at - b.at);
  let qs = 0, prev = -Infinity; for (const x of r) { if (x.at - prev > 180000) qs++; prev = x.at; }
  const days = new Set(r.filter((x) => x.ok).map((x) => new Date(x.at).toISOString().slice(0, 10))).size;
  const fail = r.filter((x) => !x.ok).length, okc = r.filter((x) => x.ok && x.complete !== undefined), noData = okc.length ? Math.round(100 * okc.filter((x) => x.complete === false).length / okc.length) + "%" : "-";
  const a = d.get("analytics") ?? {};
  const firstQ = typeof a.activatedAt === "number" ? Math.max(0, Math.round((a.activatedAt - since(a)) / 3600000)) : "-";
  const types = await db.collection("users").doc(d.id).collection("types").select("files").get();
  const bytes = types.docs.reduce((s, t) => s + Object.values(t.get("files") ?? {}).flat().reduce((x, f) => x + (f.bytes ?? 0), 0), 0);
  console.log([String(i + 1).padStart(2), label(d.id).padEnd(9), String(d.get("tz") ?? "-").padEnd(19), String(qs).padStart(3), String(days).padStart(5), String(fail).padStart(5), String(noData).padStart(7), day(d.get("lastVisibleAt")).padStart(9), String(firstQ).padStart(8), String(notif.get(d.id) ?? "-").padEnd(9), fs.has(d.id) ? "yes" : "-  ", (bytes / 1e6).toFixed(1).padStart(8)].join(" "));
}
'
