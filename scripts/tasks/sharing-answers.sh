#!/usr/bin/env bash
# Read-only: how people answer "Help us build a better KROK" (the share-data card), to see whether the "yes" rate really fell and why.
# Counts only (internal accounts excluded; no ids, no labels, no health data): per day the card was shown / answered yes / not now / opened
# "What's included"; per app version; per sign-up week with the share of people still unasked; and how long after sign-up people answer.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node --input-type=module -e '
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
initializeApp({ projectId: process.env.GCP_PROJECT_ID });
const db = getFirestore();
const DAY = 86400000, H = 3600000;
const internal = (id, a) => /^(krok-reviewer-|synthetic-)/.test(id) || a?.internal === true || a?.channel === "debug";
const since = (a) => !a || a.restoredAt !== undefined ? NaN : Math.min(...[a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((x) => typeof x === "number"));
const users = (await db.collection("users").select("analytics", "deleting", "insights", "createdAt").get()).docs
  .filter((d) => !d.get("deleting") && !internal(d.id, d.get("analytics")) && Number.isFinite(since(d.get("analytics"))));
// Sign-up time for the timing tables: when the account was created (the card can be answered before Apple sign-in is recorded).
const born = (d) => (typeof d.get("createdAt") === "number" ? d.get("createdAt") : since(d.get("analytics")));
const byId = new Map(users.map((d) => [d.id, d]));
const ev = (await db.collection("productEvents").where("name", "in", ["screen_viewed", "insights_answered"]).select("uid", "name", "at", "screen", "answer", "appVersion", "channel").get()).docs
  .map((d) => d.data()).filter((e) => byId.has(e.uid) && (e.name === "insights_answered" || e.screen === "insights"));
const dk = (t) => new Date(t).toISOString().slice(0, 10);
const table = (title, rows, cols) => { console.log("\n" + title); console.log("  " + cols.join("  ")); for (const r of rows) console.log("  " + r.join("  ")); };
const days = new Map();
for (const e of ev) {
  const r = days.get(dk(e.at)) ?? { shown: new Set(), yes: 0, not_now: 0, what: 0 };
  if (e.name === "screen_viewed") r.shown.add(e.uid); else if (e.answer === "yes") r.yes++; else if (e.answer === "not_now") r.not_now++; else if (e.answer === "what_included") r.what++;
  days.set(dk(e.at), r);
}
table("Per day (UTC): people who saw the card / yes / not now / opened What is included / yes share of answers",
  [...days].sort().map(([k, r]) => [k, String(r.shown.size).padStart(3), String(r.yes).padStart(3), String(r.not_now).padStart(3), String(r.what).padStart(3), r.yes + r.not_now ? Math.round(100 * r.yes / (r.yes + r.not_now)) + "%" : "-"]),
  ["day       ", "saw", "yes", "not", "info", "yes%"]);
const vers = new Map();
for (const e of ev.filter((e) => e.name === "insights_answered" && (e.answer === "yes" || e.answer === "not_now"))) {
  const v = e.appVersion ?? "?"; const r = vers.get(v) ?? { yes: 0, not_now: 0 }; r[e.answer]++; vers.set(v, r);
}
table("By app version (answers)", [...vers].sort().map(([v, r]) => [v.padEnd(8), String(r.yes).padStart(3), String(r.not_now).padStart(3), Math.round(100 * r.yes / (r.yes + r.not_now)) + "%"]), ["version ", "yes", "not", "yes%"]);
const chan = new Map();
for (const e of ev.filter((e) => e.name === "insights_answered" && (e.answer === "yes" || e.answer === "not_now"))) {
  const c = e.channel ?? "?"; const r = chan.get(c) ?? { yes: 0, not_now: 0 }; r[e.answer]++; chan.set(c, r);
}
table("By channel (answers)", [...chan].map(([v, r]) => [String(v).padEnd(10), String(r.yes).padStart(3), String(r.not_now).padStart(3)]), ["channel   ", "yes", "not"]);
const weeks = new Map();
for (const d of users) {
  const s = since(d.get("analytics")); const wk = dk(s - ((new Date(s).getUTCDay() + 6) % 7) * DAY);
  const i = d.get("insights"); const r = weeks.get(wk) ?? { n: 0, yes: 0, notNow: 0, unasked: 0 };
  r.n++; if (i?.on) r.yes++; else if (i?.declines) r.notNow++; else r.unasked++; weeks.set(wk, r);
}
table("By sign-up week (Monday): people / yes now / not now / not asked yet", [...weeks].sort().map(([k, r]) => [k, String(r.n).padStart(3), String(r.yes).padStart(3), String(r.notNow).padStart(3), String(r.unasked).padStart(3), r.yes + r.notNow ? Math.round(100 * r.yes / (r.yes + r.notNow)) + "%" : "-"]), ["week      ", "all", "yes", "not", "wait", "yes% of asked"]);
const first = new Map();
for (const e of ev.filter((e) => e.name === "insights_answered" && (e.answer === "yes" || e.answer === "not_now"))) if (!first.has(e.uid) || e.at < first.get(e.uid).at) first.set(e.uid, e);
const buckets = { "under 1h": [0, 0], "1-24h": [0, 0], "1-7 days": [0, 0], "over 7 days": [0, 0] };
for (const [uid, e] of first) {
  const h = (e.at - born(byId.get(uid))) / H; const b = h < 1 ? "under 1h" : h < 24 ? "1-24h" : h < 168 ? "1-7 days" : "over 7 days";
  buckets[b][e.answer === "yes" ? 0 : 1]++;
}
// Answers are events (kept 90 days); someone who says "not now" and later "yes" appears twice. The timing tables use each first answer.
table("First answer, by time since sign-up", Object.entries(buckets).map(([k, r]) => [k.padEnd(12), String(r[0]).padStart(3), String(r[1]).padStart(3)]), ["after       ", "yes", "not"]);
const vt = new Map();
for (const [uid, e] of first) {
  const h = (e.at - born(byId.get(uid))) / H; const k = (e.appVersion ?? "?") + (h < 1 ? "  new (answered within 1h of sign-up)" : "  later");
  const r = vt.get(k) ?? [0, 0]; r[e.answer === "yes" ? 0 : 1]++; vt.set(k, r);
}
table("First answer by app version and timing", [...vt].sort().map(([k, r]) => [k.padEnd(42), String(r[0]).padStart(3), String(r[1]).padStart(3)]), ["version / timing                          ", "yes", "not"]);
'
