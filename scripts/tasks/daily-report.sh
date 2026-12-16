#!/usr/bin/env bash
# The report covers calendar days up to and including yesterday (midnight cutoff, REPORT_TZ): people who signed up or answered the sharing question today appear tomorrow, and question, failure and active-day counts stop at the end of yesterday. Last sync, last opened, stored MB and the connection flags are live values.
# Read-only daily user snapshot (internal accounts excluded): ROW = one JSON line per person, sorted by sign-up;
# META = the report days; DAY = totals for yesterday and the day before; TREND = one line per day for the last 7 full days; GROWTH = one line per day since the first sign-up (people, heavy users, running questions) (calendar days in REPORT_TZ, default Toronto).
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
const users = (await db.collection("users").select("analytics", "tz", "deleting", "insights", "lastVisibleAt", "connections", "push.token", "topUserAsk.laterAt").get()).docs
  .filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))) && dkey(since(d.get("analytics"))) <= yesterday)
  .sort((a, b) => since(a.get("analytics")) - since(b.get("analytics")));
const real = new Set(users.map((d) => d.id));
// The top-user card ("What should we build next?"), distinct people per day: shown (the app reports the screen), "Not now"
// (server event, or the account last "Not now" time for days before the event existed). Messages from it are counted below.
const topShown = new Map(), topDismissed = new Map();
const addDay = (m, k, uid) => { const s = m.get(k) ?? new Set(); s.add(uid); m.set(k, s); };
for (const d of users) { const t = d.get("topUserAsk.laterAt"); if (typeof t === "number") addDay(topDismissed, dkey(t), d.id); }
const calls = new Map();
for (const r of (await db.collection("accessLog").select("uid", "ok", "at", "complete").get()).docs) { const l = calls.get(r.get("uid")) ?? []; l.push({ ok: r.get("ok"), at: r.get("at"), complete: r.get("complete") }); calls.set(r.get("uid"), l); }
const ver = new Map();
for (const e of (await db.collection("productEvents").select("uid", "appVersion", "at", "name", "screen").get()).docs) {
  const uid = e.get("uid"), name = e.get("name");
  if (real.has(uid) && name === "screen_viewed" && e.get("screen") === "top_user") addDay(topShown, dkey(e.get("at")), uid);
  if (real.has(uid) && name === "top_user_card_dismissed") addDay(topDismissed, dkey(e.get("at")), uid);
  const v = e.get("appVersion"); if (!v) continue; const p = ver.get(e.get("uid")); if (!p || e.get("at") > p.at) ver.set(e.get("uid"), { v, at: e.get("at") }); }
const integ = (await db.collectionGroup("integrations").get()).docs;
const fs = new Set(integ.filter((d) => d.id === "finalsurge").map((d) => d.ref.parent.parent.id));
// Strava: only whether a connection exists and if it needs reconnecting. Nothing from Strava itself is read.
const strava = new Map(integ.filter((d) => d.id === "strava").map((d) => [d.ref.parent.parent.id, d.get("status") === "reconnect" ? "reconnect" : "ok"]));
// Messages from "Message us" and the top-user card: counts only, never the text (read it with the feedback analytics tool).
const feedback = (await db.collectionGroup("feedback").where("at", ">=", now - 3 * DAY).select("at", "topUser", "kind").get()).docs.map((f) => ({ at: f.get("at"), top: f.get("topUser") === true, card: f.get("kind") === "top_user", uid: f.ref.parent.parent?.id }));
const hist = []; // per person, for the GROWTH lines
const blank = () => ({ newPeople: 0, newConnected: 0, newAsked: 0, questions: 0, askers: new Set(), calls: 0, failed: 0, complete: 0, withCompleteness: 0, shareYes: 0, shareNotNow: 0 });
// The last 7 full days (yesterday first) feed the TREND lines; DAY lines still cover yesterday and the day before only.
const keys = Array.from({ length: 7 }, (_, i) => dkey(now - (i + 1) * DAY));
const days = Object.fromEntries(keys.map((k) => [k, blank()]));
for (const d of users) {
  const a = d.get("analytics") ?? {}, s = since(a), r = (calls.get(d.id) ?? []).filter((x) => dkey(x.at) <= yesterday).sort((x, y) => x.at - y.at);
  const qStarts = []; let prev = -Infinity; for (const x of r) { if (x.at - prev > 180000) qStarts.push(x.at); prev = x.at; }
  const daysSince = Math.max(1, Math.round((Date.parse(yesterday) - Date.parse(dkey(s))) / DAY) + 1);
  const ins = d.get("insights");
  // Sharing answers given today (after midnight) count tomorrow.
  const shareToday = (ins?.on && ins.at && dkey(ins.at) === today) || (!ins?.on && ins?.declinedAt && dkey(ins.declinedAt) === today);
  const shareOn = ins?.on && !shareToday, shareDeclined = !ins?.on && d.get("insights.declines") && !shareToday;
  for (const [k, agg] of Object.entries(days)) {
    if (dkey(s) === k) { agg.newPeople++; if (Object.keys(d.get("connections") ?? {}).length) agg.newConnected++; if (qStarts.length) agg.newAsked++; }
    const q = qStarts.filter((t) => dkey(t) === k).length; agg.questions += q; if (q) agg.askers.add(d.id);
    for (const x of r) if (dkey(x.at) === k) { agg.calls++; if (!x.ok) agg.failed++; if (x.ok && x.complete !== undefined) { agg.withCompleteness++; if (x.complete) agg.complete++; } }
    if (ins?.on && ins.at && dkey(ins.at) === k) agg.shareYes++;
    if (!ins?.on && ins?.declinedAt && dkey(ins.declinedAt) === k) agg.shareNotNow++;
  }
  hist.push({ s: dkey(s), q: qStarts.map(dkey), ok: [...new Set(r.filter((x) => x.ok).map((x) => dkey(x.at)))] });
  const okc = r.filter((x) => x.ok && x.complete !== undefined);
  const types = await db.collection("users").doc(d.id).collection("types").select("files").get();
  const bytes = types.docs.reduce((t, x) => t + Object.values(x.get("files") ?? {}).flat().reduce((y, f) => y + (f.bytes ?? 0), 0), 0);
  console.log("ROW " + JSON.stringify({ label: label(d.id), insightsLabel: shareOn ? d.get("insights.label") : null, signedUp: dkey(s), tz: (d.get("tz") === "Europe/Kiev" ? "Europe/Kyiv" : d.get("tz")) ?? null,
    channel: a.channel ?? null, firstVersion: a.appVersion ?? null, currentVersion: ver.get(d.id)?.v ?? a.appVersion ?? null, ai: Object.keys(d.get("connections") ?? {}),
    q7: qStarts.filter((t) => dkey(t) >= keys[6]).length, qTotal: qStarts.length,
    qYesterday: qStarts.filter((t) => dkey(t) === yesterday).length, qDayBefore: qStarts.filter((t) => dkey(t) === dayBefore).length,
    daysSinceSignup: daysSince, activeDays: new Set(qStarts.map(dkey)).size,
    // Top user (🔥): used KROK on at least 3 different days in the last 14 (src/feedback/feedback.ts; the app uses the person own time zone).
    activeDays14: new Set(r.filter((x) => x.ok && dkey(x.at) >= dkey(now - 14 * DAY)).map((x) => dkey(x.at))).size,
    firstQHours: typeof a.activatedAt === "number" ? Math.max(0, Math.round((a.activatedAt - s) / 360000) / 10) : null,
    storedMB: Math.round(bytes / 1e5) / 10, share: shareOn ? "yes" : shareDeclined ? "not now" : "not asked",
    failed: r.filter((x) => !x.ok).length, missingPct: okc.length ? Math.round(100 * okc.filter((x) => x.complete === false).length / okc.length) : null,
    lastSync: d.get("lastVisibleAt") ? dkey(d.get("lastVisibleAt")) : null, finalSurge: fs.has(d.id), notifications: !!d.get("push.token"), strava: strava.get(d.id) ?? null, lastOpened: a.lastOpenedAt ? dkey(a.lastOpenedAt) : null }));
}
console.log("META " + JSON.stringify({ tz: TZ, today, yesterday, dayBefore, people: users.length }));
// newConnected / newAsked: of the people who signed up that day, how many have connected an AI / asked at least one question (as of now).
for (const k of [yesterday, dayBefore]) { const a = days[k]; console.log("DAY " + JSON.stringify({ day: k, newPeople: a.newPeople, newConnected: a.newConnected, newAsked: a.newAsked, questions: a.questions, peopleWhoAsked: a.askers.size, calls: a.calls, failed: a.failed, completePct: a.withCompleteness ? Math.round(100 * a.complete / a.withCompleteness) : null, shareYes: a.shareYes, shareNotNow: a.shareNotNow,
  messages: feedback.filter((f) => dkey(f.at) === k).length, messagesFromTopUsers: feedback.filter((f) => f.top && dkey(f.at) === k).length,
  topCardShown: topShown.get(k)?.size ?? 0, topCardMessages: feedback.filter((f) => f.card && real.has(f.uid) && dkey(f.at) === k).length, topCardDismissed: topDismissed.get(k)?.size ?? 0 })); }
// GROWTH: one line per day since the first sign-up. people = signed up by that day; questions = running total; heavy = people with
// successful AI calls on at least 3 different days in the 14 days ending that day (the same rule as the top-user card).
{ const iso = (t) => new Date(t).toISOString().slice(0, 10), first = hist.map((h) => h.s).sort()[0]; let q = 0;
  for (let t = Date.parse(first); iso(t) <= yesterday; t += DAY) { const D = iso(t), from = iso(t - 13 * DAY), qd = hist.reduce((n, h) => n + h.q.filter((x) => x === D).length, 0); q += qd;
    console.log("GROWTH " + JSON.stringify({ day: D, people: hist.filter((h) => h.s <= D).length, heavy: hist.filter((h) => h.s <= D && h.ok.filter((x) => x >= from && x <= D).length >= 3).length, questions: q, questionsDay: qd })); } }
for (const k of keys) { const a = days[k]; console.log("TREND " + JSON.stringify({ day: k, newPeople: a.newPeople, questions: a.questions, peopleWhoAsked: a.askers.size, calls: a.calls, failed: a.failed })); }
'
