import type { Firestore } from 'firebase-admin/firestore';
import type { UserDoc } from '../store/types.js';
import { AnalyticsQueryError } from './query.js';
import { isInternal, MIN_GROUP } from './rollup.js';

const DAY_MS = 86_400_000;
const SMALL_SAMPLE = 50;

export interface StravaEventRow { uid: string; name: string; at: number; screen?: string; answer?: string; reason?: string;
  stravaMode?: string; typesBucket?: string; skipAppleNative?: boolean; decision?: string; category?: string; latency?: string }

/** A breakdown value: events and distinct people, both withheld when fewer than MIN_GROUP people are behind it. */
interface Cell { people: number | null; events: number | null }

function breakdown(rows: StravaEventRow[], key: (r: StravaEventRow) => string | undefined): Record<string, Cell> {
  const groups = new Map<string, { people: Set<string>; events: number }>();
  for (const r of rows) {
    const k = key(r); if (k === undefined) continue;
    const g = groups.get(k) ?? { people: new Set<string>(), events: 0 };
    g.people.add(r.uid); g.events++; groups.set(k, g);
  }
  const out: Record<string, Cell> = {};
  for (const [k, g] of [...groups].sort((a, b) => b[1].events - a[1].events)) {
    const shown = g.people.size >= MIN_GROUP;
    out[k] = { people: shown ? g.people.size : null, events: shown ? g.events : null };
  }
  return out;
}

const people = (rows: StravaEventRow[], name: string) => new Set(rows.filter((r) => r.name === name).map((r) => r.uid));
const withhold = (n: number) => (n >= MIN_GROUP ? n : null);

/**
 * KROK's own Strava push events only (docs/STRAVA.md). Outcomes Strava returned (processed, duplicate, Strava errors)
 * are deliberately absent: Strava's API policy §5.4 is read as forbidding analytics over them until Strava agrees in writing.
 */
export function summarizeStrava(rows: StravaEventRow[], start: string, end: string, spanDays: number) {
  const screen = new Set(rows.filter((r) => r.name === 'screen_viewed' && r.screen === 'strava').map((r) => r.uid));
  const s = rows.filter((r) => r.name.startsWith('strava_'));
  const started = people(s, 'strava_connect_started');
  const connected = new Set(s.filter((r) => r.name === 'strava_connect_result' && r.answer === 'ok').map((r) => r.uid));
  const handed = people(s, 'strava_handed_over');
  const handovers = s.filter((r) => r.name === 'strava_handed_over');
  const weeks = Math.max(1, Math.round(spanDays / 7));
  const weekly = new Map<number, Set<string>>();
  for (const r of handovers) { const w = Math.floor(r.at / (7 * DAY_MS)); const set = weekly.get(w) ?? new Set<string>(); set.add(r.uid); weekly.set(w, set); }
  const weeklyCounts = [...weekly.values()].map((x) => x.size);
  const latestSettings = new Map<string, StravaEventRow>();
  for (const r of s.filter((x) => x.name === 'strava_settings_changed').sort((a, b) => a.at - b.at)) latestSettings.set(r.uid, r);
  const settings = [...latestSettings.values()];
  const notes = [
    'KROK\'s own events only. What Strava did with an upload (processed, duplicate, error) is not counted, by Strava\'s API rules.',
    `Groups smaller than ${MIN_GROUP} people are withheld (null). Internal accounts excluded. Comparisons are not causes.`,
  ];
  const reach = Math.max(screen.size, started.size, connected.size, handed.size);
  if (reach < SMALL_SAMPLE) notes.push(`Small sample: ${reach} people at most. Treat any rate as an anecdote; the pilot allows at most 10 connected athletes.`);
  return {
    period: { start, end, timezone: 'UTC', freshness: 'live (events are kept 90 days)' },
    funnel: { viewedScreen: withhold(screen.size), startedConnect: withhold(started.size), connected: withhold(connected.size), firstHandover: withhold(handed.size) },
    handovers: { total: withhold(handed.size) === null ? null : handovers.length, people: withhold(handed.size),
      perPersonPerWeek: withhold(handed.size) === null ? null : Math.round((handovers.length / handed.size / weeks) * 10) / 10,
      weeklyActivePushersAverage: withhold(handed.size) === null || !weeklyCounts.length ? null : Math.round((weeklyCounts.reduce((a, b) => a + b, 0) / weeks) * 10) / 10,
      latency: breakdown(handovers, (r) => r.latency) },
    connectResults: breakdown(s.filter((r) => r.name === 'strava_connect_result'), (r) => r.answer),
    capacityFull: withhold(new Set(s.filter((r) => r.name === 'strava_connect_result' && r.answer === 'capacity_full').map((r) => r.uid)).size),
    decisions: breakdown(s.filter((r) => r.name === 'strava_push_decision'), (r) => r.decision),
    categoriesOptedIn: breakdown(s.filter((r) => r.name === 'strava_push_decision'), (r) => r.category),
    latestSettings: {
      mode: breakdown(settings, (r) => r.stravaMode),
      typesChosen: breakdown(settings.filter((r) => r.stravaMode === 'types'), (r) => r.typesBucket),
      skipAppleWorkouts: breakdown(settings, (r) => (r.skipAppleNative === undefined ? undefined : r.skipAppleNative ? 'on' : 'off')),
    },
    newTypePrompts: breakdown(s.filter((r) => r.name === 'strava_new_type_prompt'), (r) => r.answer),
    preSubmitRetries: breakdown(s.filter((r) => r.name === 'strava_pre_submit_failed'), (r) => r.reason),
    disconnects: breakdown(s.filter((r) => r.name === 'strava_disconnected'), (r) => r.reason),
    notes,
  };
}

export async function stravaOverview(db: Firestore, start: string, end: string) {
  const s = Date.parse(start + 'T00:00:00Z'), e = Date.parse(end + 'T00:00:00Z') + DAY_MS;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new AnalyticsQueryError('bad_request', 'start_date must be on or before end_date.');
  if (e - s > 90 * DAY_MS) throw new AnalyticsQueryError('bad_request', 'At most 90 days (events are kept 90 days).');
  const [events, users] = await Promise.all([
    db.collection('productEvents').where('at', '>=', s).where('at', '<', e)
      .select('uid', 'name', 'at', 'screen', 'answer', 'reason', 'stravaMode', 'typesBucket', 'skipAppleNative', 'decision', 'category', 'latency').get(),
    db.collection('users').select('analytics').get(),
  ]);
  const internal = new Set(users.docs.filter((d) => isInternal({ uid: d.id, analytics: d.get('analytics') as UserDoc['analytics'] })).map((d) => d.id));
  const rows = events.docs.map((d) => d.data() as StravaEventRow)
    .filter((r) => !internal.has(r.uid) && (r.name.startsWith('strava_') || (r.name === 'screen_viewed' && r.screen === 'strava')));
  return summarizeStrava(rows, start, end, Math.round((e - s) / DAY_MS));
}
