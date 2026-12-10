#!/usr/bin/env bash
# Read-only daily user snapshot (internal accounts excluded): ROW = one JSON line per person, sorted by sign-up;
# META = the report days; DAY = totals for yesterday and the day before (calendar days in REPORT_TZ, default Toronto).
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
// Days are calendar days in REPORT_TZ (default America/Toronto).
const TZ = process.env.REPORT_TZ || "America/Toronto";
const DAY = 86400000, now = Date.now();
const dkey = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
const today = dkey(now), yesterday = dkey(now - DAY), dayBefore = dkey(now - 2 * DAY);
const label = (u) => createHash("sha256").update(u).digest("hex").slice(0, 8);
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const since = (a) => !a || a.restoredAt !== undefined ? NaN : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));
const users = (await db.collection("users").select("analytics", "tz", "deleting", "insights", "lastVisibleAt", "connections", "push.token").get()).docs
  .filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))))
  .sort((a, b) => since(a.get("analytics")) - since(b.get("analytics")));
const calls = new Map();
for (const r of (await db.collection("accessLog").select("uid", "ok", "at", "complete").get()).docs) { const l = calls.get(r.get("uid")) ?? []; l.push({ ok: r.get("ok"), at: r.get("at"), complete: r.get("complete") }); calls.set(r.get("uid"), l); }
const ver = new Map();
const opened = new Map();
for (const e of (await db.collection("productEvents").select("uid", "appVersion", "at", "name").get()).docs) { if (e.get("name") === "app_opened" && typeof e.get("at") === "number" && e.get("at") > (opened.get(e.get("uid")) ?? 0)) opened.set(e.get("uid"), e.get("at")); const v = e.get("appVersion"); if (!v) continue; const p = ver.get(e.get("uid")); if (!p || e.get("at") > p.at) ver.set(e.get("uid"), { v, at: e.get("at") }); }
const integ = (await db.collectionGroup("integrations").get()).docs;
const fs = new Set(integ.filter((d) => d.id === "finalsurge").map((d) => d.ref.parent.parent.id));
// Strava: only whether a connection exists and if it needs reconnecting. Nothing from Strava itself is read.
const strava = new Map(integ.filter((d) => d.id === "strava").map((d) => [d.ref.parent.parent.id, d.get("status") === "reconnect" ? "reconnect" : "ok"]));
// Messages from "Message us" and the top-user card: counts only, never the text (read it with the feedback analytics tool).
const feedback = (await db.collectionGroup("feedback").where("at", ">=", now - 3 * DAY).select("at", "topUser").get()).docs.map((f) => ({ at: f.get("at"), top: f.get("topUser") === true }));
const days = { [yesterday]: { newPeople: 0, questions: 0, askers: new Set(), calls: 0, failed: 0, complete: 0, withCompleteness: 0, shareYes: 0, shareNotNow: 0 }, [dayBefore]: { newPeople: 0, questions: 0, askers: new Set(), calls: 0, failed: 0, complete: 0, withCompleteness: 0, shareYes: 0, shareNotNow: 0 } };
for (const d of users) {
  const a = d.get("analytics") ?? {}, s = since(a), r = (calls.get(d.id) ?? []).sort((x, y) => x.at - y.at);
  const qStarts = []; let prev = -Infinity; for (const x of r) { if (x.at - prev > 180000) qStarts.push(x.at); prev = x.at; }
  const daysSince = Math.max(1, Math.round((Date.parse(today) - Date.parse(dkey(s))) / DAY) + 1);
  const ins = d.get("insights");
  for (const [k, agg] of Object.entries(days)) {
    if (dkey(s) === k) agg.newPeople++;
    const q = qStarts.filter((t) => dkey(t) === k).length; agg.questions += q; if (q) agg.askers.add(d.id);
    for (const x of r) if (dkey(x.at) === k) { agg.calls++; if (!x.ok) agg.failed++; if (x.ok && x.complete !== undefined) { agg.withCompleteness++; if (x.complete) agg.complete++; } }
    if (ins?.on && ins.at && dkey(ins.at) === k) agg.shareYes++;
    if (!ins?.on && ins?.declinedAt && dkey(ins.declinedAt) === k) agg.shareNotNow++;
  }
  const okc = r.filter((x) => x.ok && x.complete !== undefined);
  const types = await db.collection("users").doc(d.id).collection("types").select("files").get();
  const bytes = types.docs.reduce((t, x) => t + Object.values(x.get("files") ?? {}).flat().reduce((y, f) => y + (f.bytes ?? 0), 0), 0);
  console.log("ROW " + JSON.stringify({ label: label(d.id), insightsLabel: d.get("insights.on") ? d.get("insights.label") : null, signedUp: dkey(s), tz: d.get("tz") ?? null,
    firstVersion: a.appVersion ?? null, currentVersion: ver.get(d.id)?.v ?? a.appVersion ?? null, ai: Object.keys(d.get("connections") ?? {}),
    qToday: qStarts.filter((t) => dkey(t) === today).length, q7: qStarts.filter((t) => t >= now - 7 * DAY).length, qTotal: qStarts.length,
    qYesterday: qStarts.filter((t) => dkey(t) === yesterday).length, qDayBefore: qStarts.filter((t) => dkey(t) === dayBefore).length,
    daysSinceSignup: daysSince, activeDays: new Set(qStarts.map(dkey)).size,
    // Top user (🔥): used KROK on at least 3 different days in the last 14 (src/feedback/feedback.ts; the app uses the person own time zone).
    activeDays14: new Set(r.filter((x) => x.ok && x.at >= now - 14 * DAY && dkey(x.at) > dkey(now - 14 * DAY)).map((x) => dkey(x.at))).size,
    firstQHours: typeof a.activatedAt === "number" ? Math.max(0, Math.round((a.activatedAt - s) / 360000) / 10) : null,
    storedMB: Math.round(bytes / 1e5) / 10, share: d.get("insights.on") ? "yes" : d.get("insights.declines") ? "not now" : "not asked",
    failed: r.filter((x) => !x.ok).length, missingPct: okc.length ? Math.round(100 * okc.filter((x) => x.complete === false).length / okc.length) : null,
    lastSync: d.get("lastVisibleAt") ? dkey(d.get("lastVisibleAt")) : null, finalSurge: fs.has(d.id), notifications: !!d.get("push.token"), strava: strava.get(d.id) ?? null, lastOpened: opened.has(d.id) ? dkey(opened.get(d.id)) : null }));
}
console.log("META " + JSON.stringify({ tz: TZ, today, yesterday, dayBefore, people: users.length }));
for (const [k, a] of Object.entries(days)) console.log("DAY " + JSON.stringify({ day: k, newPeople: a.newPeople, questions: a.questions, peopleWhoAsked: a.askers.size, calls: a.calls, failed: a.failed, completePct: a.withCompleteness ? Math.round(100 * a.complete / a.withCompleteness) : null, shareYes: a.shareYes, shareNotNow: a.shareNotNow,
  messages: feedback.filter((f) => dkey(f.at) === k).length, messagesFromTopUsers: feedback.filter((f) => f.top && dkey(f.at) === k).length }));
'
