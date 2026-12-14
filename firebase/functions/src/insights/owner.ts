import type { Firestore } from 'firebase-admin/firestore';
import { QUESTION_GAP_MS, isInternal } from '../analytics/rollup.js';
import { AnalyticsQueryError } from '../analytics/query.js';
import { TOPICS } from '../analytics/topics.js';
import type { UserDoc } from '../store/types.js';
import { peopleCount, summarizeTopUserCard } from '../feedback/feedback.js';
import type { InsightsProfile } from './profile.js';

/**
 * The owner's tools on KROK Analytics for people who said yes to "Help us build a better KROK".
 * Individual records are found by the random label only, never the account ID, and every individual read is recorded
 * in analyticsAccess (tool, label, time; no health data), kept one year.
 */

const DAY_MS = 86_400_000;
const ACCESS_TTL_MS = 365 * DAY_MS;
export const LABEL_RE = /^[0-9a-f]{10}$/;

interface Consenting { uid: string; user: UserDoc; profile: InsightsProfile | null }

async function recordAccess(db: Firestore, tool: string, labels: string[], now: number) {
  await db.collection('analyticsAccess').add({ tool, labels: labels.slice(0, 500), count: labels.length, at: now, expireAt: new Date(now + ACCESS_TTL_MS) });
}

async function loadConsenting(db: Firestore): Promise<Consenting[]> {
  const snap = await db.collection('users').where('insights.on', '==', true).get();
  const people = snap.docs
    .map((d) => ({ uid: d.id, user: d.data() as UserDoc }))
    .filter((p) => !p.user.deleting && p.user.insights?.label && !isInternal({ uid: p.uid, analytics: p.user.analytics }));
  const profiles = people.length ? await db.getAll(...people.map((p) => db.doc(`users/${p.uid}/insights/profile`))) : [];
  return people.map((p, i) => ({ ...p, profile: profiles[i]?.exists ? (profiles[i]!.data() as InsightsProfile) : null }));
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round(((s[m - 1]! + s[m]!) / 2) * 10) / 10;
};
const tally = (xs: (string | null | undefined)[]) => {
  const m: Record<string, number> = {};
  for (const x of xs) m[x ?? 'unknown'] = (m[x ?? 'unknown'] ?? 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
};
const ageBand = (age: number | null) => (age === null ? 'unknown' : age < 25 ? '<25' : age < 35 ? '25-34' : age < 45 ? '35-44' : age < 55 ? '45-54' : '55+');

/** Average weekly training hours over the profile's 12 weeks, and the sport with the most sessions in the last 52 weeks. */
function trainingSummary(p: InsightsProfile | null) {
  if (!p) return { weeklyHours: null, topSport: null, sports: [] as string[] };
  const hours = p.training.weeks.map((w) => sum(w.sports.map((s) => s.hours ?? 0)));
  return {
    weeklyHours: hours.length ? Math.round((sum(hours) / hours.length) * 10) / 10 : null,
    topSport: p.training.last52Weeks[0]?.sport ?? null,
    sports: p.training.last52Weeks.map((s) => s.sport),
  };
}

const questions28d = (p: InsightsProfile | null) => (p ? sum(p.usage.questionsPerWeek.slice(-4).map((w) => w.count)) : null);

/** Consent rate among real people, and aggregates over everyone who said yes. */
export async function audienceOverview(db: Firestore) {
  const all = await db.collection('users').select('insights', 'analytics', 'deleting').get();
  const real = all.docs.filter((d) => d.get('deleting') !== true && !isInternal({ uid: d.id, analytics: d.get('analytics') as UserDoc['analytics'] }));
  const states = real.map((d) => d.get('insights') as UserDoc['insights']);
  const people = await loadConsenting(db);
  const withProfile = people.filter((p) => p.profile);
  const training = withProfile.map((p) => trainingSummary(p.profile));
  return {
    consent: {
      accounts: real.length,
      yes: states.filter((i) => i?.on).length,
      notNow: states.filter((i) => i && !i.on && (i.declines ?? 0) > 0 && i.withdrawnAt === undefined).length,
      turnedOff: states.filter((i) => i && !i.on && i.withdrawnAt !== undefined).length,
      neverAnswered: states.filter((i) => !i).length,
    },
    profiles: withProfile.length,
    ageBands: tally(withProfile.map((p) => ageBand(p.profile!.about.age))),
    sex: tally(withProfile.map((p) => p.profile!.about.sex)),
    peoplePerSport: tally(training.flatMap((t) => t.sports)),
    medianWeeklyTrainingHours: median(training.map((t) => t.weeklyHours).filter((h): h is number => h !== null)),
    medianRunningKmPerWeek: median(withProfile.map((p) => {
      const ks = p.profile!.training.runningWeekly.map((w) => w.km).filter((k): k is number => k !== null);
      return ks.length ? sum(ks) / p.profile!.training.runningWeekly.length : null;
    }).filter((k): k is number => k !== null)),
    sourceApps: tally(withProfile.flatMap((p) => p.profile!.sources.apps.map((a) => a.name))),
    devices: tally(withProfile.flatMap((p) => p.profile!.sources.devices.map((a) => a.name))),
    assistants: tally(people.flatMap((p) => Object.keys(p.user.connections ?? {}))),
    medianQuestionsLast28d: median(withProfile.map((p) => questions28d(p.profile)).filter((q): q is number => q !== null)),
    notes: ['Only people who said yes to "Help us build a better KROK"; internal accounts excluded. Profiles are rebuilt daily.'],
  };
}

export interface UserListFilters { sport?: string; assistant?: string; sex?: string; min_age?: number; max_age?: number; active_within_days?: number; limit?: number }

/** One row per consenting person, by label. */
export async function userList(db: Firestore, f: UserListFilters, now = Date.now()) {
  const people = await loadConsenting(db);
  const rows = people.map((p) => {
    const t = trainingSummary(p.profile);
    return {
      label: p.user.insights!.label!,
      consentedAt: p.user.insights!.at,
      age: p.profile?.about.age ?? null,
      sex: p.profile?.about.sex ?? null,
      topSport: t.topSport,
      sports: t.sports,
      weeklyTrainingHours: t.weeklyHours,
      assistants: Object.keys(p.user.connections ?? {}).sort(),
      lastActiveAt: p.profile?.usage.lastActiveAt ?? p.user.lastVisibleAt ?? null,
      questionsLast28d: questions28d(p.profile),
      profileBuiltAt: p.profile?.builtAt ?? null,
    };
  }).filter((r) =>
    (!f.sport || r.sports.some((s) => s.toLowerCase().includes(f.sport!.toLowerCase())))
    && (!f.assistant || r.assistants.includes(f.assistant))
    && (!f.sex || r.sex === f.sex)
    && (f.min_age === undefined || (r.age !== null && r.age >= f.min_age))
    && (f.max_age === undefined || (r.age !== null && r.age <= f.max_age))
    && (f.active_within_days === undefined || (r.lastActiveAt !== null && now - r.lastActiveAt <= f.active_within_days * DAY_MS)))
    .sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0))
    .slice(0, Math.min(Math.max(f.limit ?? 100, 1), 500));
  await recordAccess(db, 'user_list', rows.map((r) => r.label), now);
  return { people: rows, total: rows.length, notes: ['Use user_detail with a label for the full profile. A null value means nothing was recorded.'] };
}

/** The full profile of one consenting person. */
export async function userDetail(db: Firestore, label: string, now = Date.now()) {
  if (!LABEL_RE.test(label)) throw new AnalyticsQueryError('bad_request', 'A label is 10 lowercase hex characters, as user_list shows it.');
  const snap = await db.collection('users').where('insights.label', '==', label).limit(2).get();
  const doc = snap.docs.find((d) => (d.data() as UserDoc).insights?.on === true && d.get('deleting') !== true && !isInternal({ uid: d.id, analytics: d.get('analytics') as UserDoc['analytics'] }));
  if (!doc) throw new AnalyticsQueryError('not_found', 'No one who said yes has this label (they may have turned it off).');
  const profile = await db.doc(`users/${doc.id}/insights/profile`).get();
  await recordAccess(db, 'user_detail', [label], now);
  const user = doc.data() as UserDoc;
  return {
    label,
    consentedAt: user.insights!.at,
    profile: profile.exists ? profile.data() : null,
    notes: profile.exists ? ['Rebuilt daily; see builtAt. A null value means nothing was recorded, not zero.'] : ['The profile is built within minutes of a yes; if that failed, the daily rebuild (06:30 Toronto) builds it.'],
  };
}

/** Question topics and frequency over everyone (no individual rows), plus consent answers. */
export async function usagePatterns(db: Firestore, start: string, end: string) {
  const s = Date.parse(start + 'T00:00:00Z'), e = Date.parse(end + 'T00:00:00Z') + DAY_MS;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new AnalyticsQueryError('bad_request', 'start_date must be on or before end_date.');
  if (e - s > 90 * DAY_MS) throw new AnalyticsQueryError('bad_request', 'At most 90 days (the access log keeps 90 days).');
  const [access, users] = await Promise.all([
    db.collection('accessLog').where('at', '>=', s).where('at', '<', e).select('uid', 'ok', 'topic', 'at', 'tool', 'error').get(),
    db.collection('users').select('analytics', 'deleting', 'topUserAsk').get(),
  ]);
  const internal = new Set(users.docs.filter((d) => isInternal({ uid: d.id, analytics: d.get('analytics') as UserDoc['analytics'] })).map((d) => d.id));
  // Same people as usage_overview: known accounts that are not internal and not being deleted.
  const real = new Set(users.docs.filter((d) => !internal.has(d.id) && d.get('deleting') !== true).map((d) => d.id));
  const q = summarizeQuestions(access.docs.map((d) => ({ uid: String(d.get('uid')), at: Number(d.get('at')), ok: d.get('ok') === true, topic: d.get('topic') })).filter((r) => real.has(r.uid)));
  const weeks = (e - s) / (7 * DAY_MS);
  const bucket = (n: number) => { const w = n / weeks; return w < 1 ? 'under 1 a week' : w < 3 ? '1-3 a week' : w < 7 ? '3-7 a week' : '7+ a week'; };
  const events = await db.collection('productEvents').where('at', '>=', s).where('at', '<', e).select('uid', 'name', 'screen', 'answer', 'reason', 'type', 'action', 'length', 'trigger').get();
  const ev = events.docs.filter((d) => !internal.has(String(d.get('uid'))));
  // Each value of one event's property: how many times, and by how many distinct people (1 to 4 show as "fewer than 5").
  const byPeople = (name: string, field: string) => {
    const m = new Map<string, { times: number; people: Set<string> }>();
    for (const d of ev) if (d.get('name') === name && d.get(field) !== undefined) {
      const v = String(d.get(field)); const g = m.get(v) ?? { times: 0, people: new Set<string>() };
      g.times++; g.people.add(String(d.get('uid'))); m.set(v, g);
    }
    return Object.fromEntries([...m].sort((a, b) => b[1].times - a[1].times).map(([v, g]) => [v, { times: g.times, people: peopleCount(g.people.size) }]));
  };
  // AI tool calls by tool, and failed calls by reason (fixed codes; older rows have no reason).
  const realCalls = access.docs.filter((d) => real.has(String(d.get('uid'))));
  const tally2 = (vals: string[]) => Object.fromEntries(Object.entries(vals.reduce<Record<string, number>>((m, v) => { m[v] = (m[v] ?? 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]));
  const toolCalls = tally2(realCalls.map((d) => String(d.get('tool') ?? 'unknown')));
  const failedCalls = tally2(realCalls.filter((d) => d.get('ok') !== true).map((d) => String(d.get('error') ?? 'not_recorded')));
  // The top-user card: shown (app), message sent (stored message), "Not now" (server event or the account's last one).
  const feedback = await db.collectionGroup('feedback').where('at', '>=', s).where('at', '<', e).select('kind').get();
  const inPeriod = (t: unknown) => typeof t === 'number' && t >= s && t < e;
  const topUserCard = summarizeTopUserCard({
    shown: ev.filter((d) => d.get('name') === 'screen_viewed' && d.get('screen') === 'top_user').map((d) => String(d.get('uid'))),
    sent: feedback.docs.filter((d) => d.get('kind') === 'top_user' && d.ref.parent.parent?.parent.id === 'users').map((d) => d.ref.parent.parent!.id).filter((u) => real.has(u)),
    dismissed: [...ev.filter((d) => d.get('name') === 'top_user_card_dismissed').map((d) => String(d.get('uid'))),
      ...users.docs.filter((d) => real.has(d.id) && inPeriod(d.get('topUserAsk.laterAt'))).map((d) => d.id)],
  });
  const by = (name: string, field: string) => {
    const m: Record<string, number> = {};
    for (const d of ev) if (d.get('name') === name) { const v = String(d.get(field) ?? 'unknown'); m[v] = (m[v] ?? 0) + 1; }
    return m;
  };
  return {
    period: { start, end, timezone: 'UTC' },
    questions: q.questions,
    activePeople: q.activePeople,
    topics: Object.fromEntries(Object.entries(q.topics).sort((a, b) => b[1] - a[1])),
    questionsBeforeTopicTracking: q.untagged,
    frequency: tally([...q.perPerson.values()].map(bucket)),
    screens: by('screen_viewed', 'screen'),
    insightsAnswers: by('insights_answered', 'answer'),
    notificationAnswers: by('notifications_answered', 'answer'),
    notificationsOpened: by('notification_opened', 'type'),
    exitReasons: by('exit_reason', 'reason'),
    topUserCard,
    actions: byPeople('action_tapped', 'action'),
    sessionLengths: byPeople('app_backgrounded', 'length'),
    syncTriggers: byPeople('sync_finished', 'trigger'),
    toolCalls,
    failedCallsByReason: failedCalls,
    notes: ['Questions are estimated as in usage_overview: one person\'s tool calls less than 3 minutes apart are one question.',
      'Topics are worked out from which KROK tool the assistant used, never from the question text. A question that touched several topics counts once under each, so topics can add up to more than questions. Internal accounts excluded.',
      'topUserCard ("What should we build next?") counts distinct people in the period: shown the card, sent a message from it, tapped "Not now". 1 to 4 people show as "fewer than 5". A person who closes the app without answering sees it again on a later launch, so shown can be larger than sent plus dismissed. Shown is reported by app versions that have the card; sent and dismissed are recorded by the server.',
      'actions: buttons and switches used (fixed names, never what was typed), with how many times and how many distinct people. sessionLengths: how long the app was open each time before it went to the background. syncTriggers: what started each sync the app reported. These three come only from app versions that report them; empty before people update.',
      'toolCalls: AI tool calls by KROK tool. failedCallsByReason: failed calls by fixed reason code (not_recorded = before reasons were recorded). All calls, not questions. Internal accounts excluded.'],
  };
}

interface AccessCall { uid: string; at: number; ok: boolean; topic?: unknown }

/**
 * Groups tool calls into estimated questions exactly as the daily rollup does (calls under QUESTION_GAP_MS apart are
 * one question), then counts questions per person and per topic. Only successful calls contribute a topic.
 */
export function summarizeQuestions(calls: AccessCall[]) {
  const topics: Record<string, number> = Object.fromEntries(TOPICS.map((t) => [t, 0]));
  const byUid = new Map<string, AccessCall[]>();
  for (const c of calls) { const l = byUid.get(c.uid) ?? []; l.push(c); byUid.set(c.uid, l); }
  const perPerson = new Map<string, number>();
  let questions = 0, untagged = 0, activePeople = 0;
  for (const [uid, rows] of byUid) {
    rows.sort((a, b) => a.at - b.at);
    if (rows.some((r) => r.ok)) activePeople++;
    let seen: Set<string> | null = null, anyOk = false, prev = -Infinity;
    const close = () => {
      if (!seen) return;
      questions++; perPerson.set(uid, (perPerson.get(uid) ?? 0) + 1);
      if (seen.size) for (const t of seen) topics[t]!++;
      else if (anyOk) untagged++;
    };
    for (const r of rows) {
      if (r.at - prev > QUESTION_GAP_MS) { close(); seen = new Set(); anyOk = false; }
      anyOk ||= r.ok;
      if (r.ok && typeof r.topic === 'string' && r.topic in topics) seen!.add(r.topic);
      prev = r.at;
    }
    close();
  }
  return { questions, activePeople, topics, untagged, perPerson };
}
