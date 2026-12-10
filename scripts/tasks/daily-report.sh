#!/usr/bin/env bash
# Read-only daily user snapshot (internal accounts excluded), one JSON line per person, sorted by sign-up.
# Non-health account and usage facts only. Health values of people who said yes are read through the analytics tools
# (access logged), never printed here: job logs must never hold health data.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { createHash } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const DAY = 86400000, now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
const dkey = (t) => new Date(t).toISOString().slice(0, 10);
const label = (u) => createHash("sha256").update(u).digest("hex").slice(0, 8);
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const since = (a) => !a || a.restoredAt !== undefined ? NaN : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));
const users = (await db.collection("users").select("analytics", "tz", "deleting", "insights", "lastVisibleAt", "connections").get()).docs
  .filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))))
  .sort((a, b) => since(a.get("analytics")) - since(b.get("analytics")));
const calls = new Map();
for (const r of (await db.collection("accessLog").select("uid", "ok", "at", "complete").get()).docs) { const l = calls.get(r.get("uid")) ?? []; l.push({ ok: r.get("ok"), at: r.get("at"), complete: r.get("complete") }); calls.set(r.get("uid"), l); }
const ver = new Map();
for (const e of (await db.collection("productEvents").select("uid", "appVersion", "at").get()).docs) { const v = e.get("appVersion"); if (!v) continue; const p = ver.get(e.get("uid")); if (!p || e.get("at") > p.at) ver.set(e.get("uid"), { v, at: e.get("at") }); }
const fs = new Set((await db.collectionGroup("integrations").get()).docs.filter((d) => d.id === "finalsurge").map((d) => d.ref.parent.parent.id));
for (const d of users) {
  const a = d.get("analytics") ?? {}, s = since(a), r = (calls.get(d.id) ?? []).sort((x, y) => x.at - y.at);
  const qStarts = []; let prev = -Infinity; for (const x of r) { if (x.at - prev > 180000) qStarts.push(x.at); prev = x.at; }
  const days = Math.max(1, Math.floor((Date.parse(today) - Date.parse(dkey(s))) / DAY) + 1);
  const okc = r.filter((x) => x.ok && x.complete !== undefined);
  const types = await db.collection("users").doc(d.id).collection("types").select("files").get();
  const bytes = types.docs.reduce((t, x) => t + Object.values(x.get("files") ?? {}).flat().reduce((y, f) => y + (f.bytes ?? 0), 0), 0);
  console.log("ROW " + JSON.stringify({ label: label(d.id), insightsLabel: d.get("insights.on") ? d.get("insights.label") : null, signedUp: dkey(s), tz: d.get("tz") ?? null,
    firstVersion: a.appVersion ?? null, currentVersion: ver.get(d.id)?.v ?? a.appVersion ?? null, ai: Object.keys(d.get("connections") ?? {}),
    qToday: qStarts.filter((t) => dkey(t) === today).length, q7: qStarts.filter((t) => t >= now - 7 * DAY).length, qTotal: qStarts.length,
    daysSinceSignup: days, activeDays: new Set(qStarts.map(dkey)).size,
    firstQHours: typeof a.activatedAt === "number" ? Math.max(0, Math.round((a.activatedAt - s) / 360000) / 10) : null,
    storedMB: Math.round(bytes / 1e5) / 10, share: d.get("insights.on") ? "yes" : d.get("insights.declines") ? "not now" : "not asked",
    failed: r.filter((x) => !x.ok).length, missingPct: okc.length ? Math.round(100 * okc.filter((x) => x.complete === false).length / okc.length) : null,
    lastSync: d.get("lastVisibleAt") ? dkey(d.get("lastVisibleAt")) : null, finalSurge: fs.has(d.id) }));
}
'
