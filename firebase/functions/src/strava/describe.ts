/**
 * The title and the "🐊 Synced with KROK:" line of a workout sent to Strava (docs/STRAVA.md). Fixed rules, no AI, km and English.
 *
 * Everything here comes from the user's own Apple Health data: the FIT file the phone built and the workouts already
 * synced to KROK. Nothing Strava returns is used.
 *
 * Rules that keep it from embarrassing anyone:
 * - No effort words (easy, tempo, zone 2) and no heart rate: people hide heart rate on Strava, and text would show it.
 * - A label ("Long", "Hilly") only when the numbers clearly support it; otherwise sport and distance (or duration).
 * - "Since <date>" claims only against comparable workouts (same sport, same indoor/outdoor), Strava's own copies and
 *   hand-typed entries left out, overlapping recordings of one session counted once.
 */

/** How the description starts (change here only: the phone does not build it). */
export const KROK_PREFIX = '🐊 Synced with KROK: ';

export interface TrackPoint {
  /** Unix ms. */
  t: number;
  /** Cumulative metres, or null. */
  d: number | null;
  /** Metres above sea level, or null. */
  alt: number | null;
}

export interface PastWorkout {
  s: number;
  e: number;
  actName: string;
  indoor: boolean;
  distM: number | null;
}

export interface DescribeInput {
  actName: string;
  indoor: boolean;
  startMs: number;
  endMs: number;
  /** Apple's distance (metres), or null. */
  distM: number | null;
  track: TrackPoint[];
  /** Earlier workouts of this person (any sport), already filtered to trusted sources. */
  history: PastWorkout[];
  /** IANA time zone for dates, e.g. "Europe/Kyiv". */
  timeZone: string;
}

export interface Description { name: string; description: string | null }

type Kind = 'run' | 'ride' | 'walk' | 'hike' | 'swim' | 'other';

const KIND: Record<string, Kind> = {
  Running: 'run', 'Track And Field': 'run', 'Wheelchair Run Pace': 'run',
  Cycling: 'ride', 'Hand Cycling': 'ride',
  Walking: 'walk', 'Wheelchair Walk Pace': 'walk',
  Hiking: 'hike',
  Swimming: 'swim',
};

const LABEL: Record<string, string> = {
  Running: 'Run', Cycling: 'Ride', Walking: 'Walk', Hiking: 'Hike', Swimming: 'Swim', 'Hand Cycling': 'Hand Cycle',
  'Traditional Strength Training': 'Strength', 'Functional Strength Training': 'Strength', 'Core Training': 'Core',
  'Mixed Cardio': 'Cardio', 'Cross Training': 'Cross Training', 'Stair Climbing': 'Stair Climb',
  'Cross Country Skiing': 'Cross-Country Ski', 'Downhill Skiing': 'Ski', 'Preparation And Recovery': 'Recovery',
  'Mind And Body': 'Mind & Body', 'Paddle Sports': 'Paddle', 'Surfing Sports': 'Surf', 'Disc Sports': 'Disc',
};

/** Noun for "5th run in 7 days" and the activity for "42.0 km of running". */
const NOUN: Record<Kind, string> = { run: 'run', ride: 'ride', walk: 'walk', hike: 'hike', swim: 'swim', other: 'session' };
const ACTIVITY: Record<Kind, string> = { run: 'running', ride: 'riding', walk: 'walking', hike: 'hiking', swim: 'swimming', other: 'training' };

const DAY = 86_400_000;

export const kindOf = (actName: string): Kind => KIND[actName] ?? 'other';

function label(actName: string, indoor: boolean): string {
  const base = LABEL[actName] ?? actName;
  if (!indoor) return base;
  const k = kindOf(actName);
  return k === 'run' ? 'Treadmill Run' : k === 'ride' ? 'Indoor Ride' : k === 'walk' ? 'Indoor Walk' : base;
}

const km = (m: number) => (m >= 100_000 ? (m / 1000).toFixed(0) : (m / 1000).toFixed(1));

function duration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const pace = (secPerKm: number) => {
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}/km`;
};

function dateText(ms: number, now: number, timeZone: string): string {
  const fmt = (o: Intl.DateTimeFormatOptions) => {
    try { return new Intl.DateTimeFormat('en-GB', { ...o, timeZone }).format(new Date(ms)); } catch { return new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' }).format(new Date(ms)); }
  };
  const sameYear = fmt({ year: 'numeric' }) === (() => { try { return new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone }).format(new Date(now)); } catch { return ''; } })();
  return sameYear ? fmt({ day: 'numeric', month: 'short' }) : fmt({ day: 'numeric', month: 'short', year: 'numeric' });
}

const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]!);
};

const thousands = (n: number) => Math.round(n).toLocaleString('en-GB');

/** Local calendar parts of a moment, in the workout's time zone (UTC if the zone is unknown). */
interface LocalParts { year: number; month: number; dayNo: number; minuteOfDay: number }
function localParts(timeZone: string): (ms: number) => LocalParts {
  let fmt: Intl.DateTimeFormat;
  try { fmt = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }); }
  catch { fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }); }
  return (ms) => {
    const p: Record<string, number> = {};
    for (const x of fmt.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value);
    return { year: p.year!, month: p.month!, dayNo: Math.floor(Date.UTC(p.year!, p.month! - 1, p.day!) / DAY), minuteOfDay: p.hour! * 60 + p.minute! };
  };
}
/** Monday-based week number (1 Jan 1970 was a Thursday). */
const weekNo = (dayNo: number) => Math.floor((dayNo + 3) / 7);
const clock = (minuteOfDay: number) => `${Math.floor(minuteOfDay / 60)}:${String(minuteOfDay % 60).padStart(2, '0')}`;
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Round totals worth a mention: km for distance sports. */
function distanceStep(kind: Kind, totalKm: number): number {
  if (kind === 'swim') return totalKm < 100 ? 25 : 100;
  if (kind === 'ride') return totalKm < 5000 ? 1000 : 2500;
  return totalKm < 1000 ? 250 : totalKm < 5000 ? 500 : 1000;
}
const EARTH_KM = 40_075;
const MARATHON_KM = 42.195;
/** A well-known comparison for a lifetime distance (never a place near the person). */
function distanceComparison(kind: Kind, totalKm: number): string {
  if (kind === 'ride') {
    const laps = totalKm / EARTH_KM;
    return laps >= 1 ? ` (${laps.toFixed(1)}× around the Earth)` : ` (${Math.round(laps * 100)}% of the way around the Earth)`;
  }
  if (kind === 'run' || kind === 'walk' || kind === 'hike') return ` (${thousands(totalKm / MARATHON_KM)} marathons’ worth)`;
  return '';
}
const EIFFEL_M = 330;

/** Climbing in metres from altitude readings, ignoring wobbles under 3 m (barometer and GPS noise). */
export function ascent(track: TrackPoint[]): number | null {
  const alts = track.map((p) => p.alt).filter((a): a is number => a !== null && Number.isFinite(a));
  if (alts.length < 10) return null;
  let up = 0, ref = alts[0]!;
  for (const a of alts) {
    if (a > ref + 3) { up += a - ref; ref = a; } else if (a < ref - 3) ref = a;
  }
  return up;
}

/** Moving seconds between two cumulative distances (gaps over 10 s, i.e. pauses, are not counted). */
function movingSecondsBetween(track: TrackPoint[], fromM: number, toM: number): number | null {
  let secs = 0, started = false;
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1]!, b = track[i]!;
    if (a.d === null || b.d === null) continue;
    if (b.d <= fromM) continue;
    if (a.d >= toM) break;
    started = true;
    const dt = (b.t - a.t) / 1000;
    if (dt > 0 && dt <= 10) secs += dt;
  }
  return started && secs > 0 ? secs : null;
}

/** Full-km splits in seconds (moving time), from the cumulative distance in the file. */
export function kmSplits(track: TrackPoint[]): number[] {
  const last = [...track].reverse().find((p) => p.d !== null)?.d ?? 0;
  const out: number[] = [];
  for (let k = 1; k * 1000 <= last; k++) {
    const s = movingSecondsBetween(track, (k - 1) * 1000, k * 1000);
    if (s === null) return out;
    out.push(s);
  }
  return out;
}

/** Closest altitude to a cumulative distance (for net climb per half). */
function altAt(track: TrackPoint[], m: number): number | null {
  let best: TrackPoint | null = null;
  for (const p of track) if (p.d !== null && p.alt !== null && (best === null || Math.abs(p.d - m) < Math.abs(best.d! - m))) best = p;
  return best?.alt ?? null;
}

/** Recordings of one session by two apps count once (keep the longer distance). */
function dedupe(list: PastWorkout[]): PastWorkout[] {
  const sorted = [...list].sort((a, b) => a.s - b.s);
  const out: PastWorkout[] = [];
  for (const w of sorted) {
    const prev = out[out.length - 1];
    if (prev && Math.min(prev.e, w.e) - Math.max(prev.s, w.s) > 0.5 * Math.min(prev.e - prev.s, w.e - w.s)) {
      if ((w.distM ?? 0) > (prev.distM ?? 0)) out[out.length - 1] = w;
      continue;
    }
    out.push(w);
  }
  return out;
}

export function describeWorkout(input: DescribeInput, now = Date.now()): Description {
  const kind = kindOf(input.actName);
  const lbl = label(input.actName, input.indoor);
  const elapsed = input.endMs - input.startMs;
  const dist = input.distM !== null && input.distM >= 300 ? input.distM : null;
  const distanceSport = kind !== 'other' && dist !== null;
  const climb = !input.indoor && distanceSport ? ascent(input.track) : null;

  const history = dedupe(input.history.filter((w) => w.e <= input.startMs));
  const sameSport = history.filter((w) => kindOf(w.actName) === kind && (kind === 'other' ? w.actName === input.actName : true) && w.indoor === input.indoor);
  const oldest = history.length ? Math.min(...history.map((w) => w.s)) : input.startMs;
  const coveredDays = (input.startMs - oldest) / DAY;
  const date = (ms: number) => dateText(ms, now, input.timeZone);

  // ---- Title ----
  let name: string;
  if (!distanceSport) {
    name = `${lbl} · ${duration(elapsed)}`;
  } else {
    const d = dist!;
    const recent = sameSport.filter((w) => w.e > input.startMs - 42 * DAY && w.distM !== null).map((w) => w.distM!).sort((a, b) => a - b);
    const median = recent.length >= 4 ? recent[Math.floor(recent.length / 2)]! : null;
    const longMin = kind === 'run' ? 15_000 : kind === 'ride' ? 60_000 : kind === 'walk' || kind === 'hike' ? 15_000 : Infinity;
    const isLong = !input.indoor && median !== null && d >= longMin && d >= 1.35 * median;
    const perKm = climb !== null ? climb / (d / 1000) : 0;
    const isHilly = climb !== null && (
      (kind === 'run' && climb >= 150 && perKm >= 20) || (kind === 'ride' && climb >= 500 && perKm >= 12) ||
      ((kind === 'walk' || kind === 'hike') && climb >= 200 && perKm >= 25));
    const climbText = climb !== null && (isHilly || (kind === 'hike' && climb >= 100)) ? ` (+${Math.round(climb)} m)` : '';
    const prefix = isLong ? 'Long ' : isHilly && kind !== 'hike' ? 'Hilly ' : '';
    name = `${prefix}${lbl} · ${km(d)} km${climbText}`;
  }

  // ---- Insights: each has a priority (1 = rarest, most interesting); the line keeps the best two ----
  const found: { p: number; text: string }[] = [];
  const add = (p: number, text: string) => found.push({ p, text });
  const noun = kind === 'other' ? `${(LABEL[input.actName] ?? input.actName).toLowerCase()} session` : NOUN[kind];
  const sportName = kind === 'other' ? (LABEL[input.actName] ?? input.actName).toLowerCase() : ACTIVITY[kind];
  const local = localParts(input.timeZone);
  const here = local(input.startMs);
  const longHistory = coveredDays >= 365;

  // Counts: 50th, 100th, every 100th after; every 50th of the year.
  const count = sameSport.length + 1;
  if (count === 50 || (count >= 100 && count % 100 === 0)) add(1, `${ordinal(count)} ${noun} recorded.`);
  const thisYear = sameSport.filter((w) => local(w.s).year === here.year);
  const yearCount = thisYear.length + 1;
  if (yearCount % 50 === 0) add(3, `${ordinal(yearCount)} ${noun} of ${here.year}.`);

  // Every week in a row with one of these, up to this week.
  const weeks = new Set(sameSport.map((w) => weekNo(local(w.s).dayNo)));
  let streak = 1;
  for (let wk = weekNo(here.dayNo) - 1; weeks.has(wk); wk--) streak++;
  if (streak >= 6) add(streak >= 12 ? 3 : 5, `${sportName[0]!.toUpperCase()}${sportName.slice(1)} every week for ${streak} weeks.`);

  // Earliest or latest start of the year (at least 10 this year, and early or late in the day).
  if (thisYear.length >= 9) {
    const times = thisYear.map((w) => local(w.s).minuteOfDay);
    if (here.minuteOfDay < 7 * 60 && here.minuteOfDay < Math.min(...times)) add(4, `Earliest ${noun} of ${here.year} (${clock(here.minuteOfDay)}).`);
    else if (here.minuteOfDay >= 20 * 60 && here.minuteOfDay > Math.max(...times)) add(4, `Latest ${noun} of ${here.year} (${clock(here.minuteOfDay)}).`);
  }

  if (!distanceSport && kind === 'other') {
    // Time spent: round totals of hours, and this year's sessions.
    const hours = (list: PastWorkout[]) => list.reduce((a, w) => a + (w.e - w.s), 0) / 3_600_000;
    const before = hours(sameSport), after = before + elapsed / 3_600_000;
    const step = after < 100 ? 25 : 50;
    if (Math.floor(before / step) < Math.floor(after / step)) add(1, `Passed ${Math.floor(after / step) * step} hours of ${sportName}.`);
    if (yearCount >= 3) add(7, `${yearCount} ${noun}s in ${here.year}, ${Math.round(hours(thisYear) + elapsed / 3_600_000)} h in total.`);
  }

  if (distanceSport) {
    const d = dist!;
    // Lifetime distance passing a round number, with a well-known comparison.
    const beforeKm = sameSport.reduce((a, w) => a + (w.distM ?? 0), 0) / 1000, afterKm = beforeKm + d / 1000;
    const step = distanceStep(kind, afterKm);
    if (Math.floor(beforeKm / step) < Math.floor(afterKm / step)) {
      const mark = Math.floor(afterKm / step) * step;
      add(1, `Passed ${thousands(mark)} km of ${ACTIVITY[kind]}${distanceComparison(kind, mark)}.`);
    }

    // Longest since: the last time one was at least as long, at least 30 days ago.
    const longer = sameSport.filter((w) => w.distM !== null && w.distM >= d).sort((a, b) => b.s - a.s)[0];
    if (longer && input.startMs - longer.s >= 30 * DAY) add(2, `Longest ${noun} since ${date(longer.s)}.`);
    else if (!longer && sameSport.length >= 5 && coveredDays >= 180) add(2, longHistory ? `Longest ${noun} yet.` : `Longest ${noun} in at least ${Math.floor(coveredDays / 30)} months.`);

    // Fastest at a similar distance (±15%), whole-workout average including pauses on both sides.
    if (kind !== 'swim') {
      const speed = d / elapsed;
      const similar = sameSport.filter((w) => w.distM !== null && w.distM >= d * 0.85 && w.distM <= d * 1.15);
      const faster = similar.filter((w) => w.distM! / (w.e - w.s) >= speed).sort((a, b) => b.s - a.s)[0];
      if (similar.length >= 3 && faster && input.startMs - faster.s >= 30 * DAY) add(2, `Fastest ${noun} of this length since ${date(faster.s)}.`);
      else if (similar.length >= 5 && !faster && coveredDays >= 180) add(2, longHistory ? `Fastest ${noun} of this length yet.` : `Fastest ${noun} of this length in at least ${Math.floor(coveredDays / 30)} months.`);
    }

    // Biggest calendar month so far (needs 6 earlier months with some of this sport).
    const monthKey = (ms: number) => { const l = local(ms); return l.year * 12 + l.month - 1; };
    const months = new Map<number, number>();
    for (const w of sameSport) months.set(monthKey(w.s), (months.get(monthKey(w.s)) ?? 0) + (w.distM ?? 0));
    const thisMonth = monthKey(input.startMs);
    const monthTotal = (months.get(thisMonth) ?? 0) + d;
    const earlier = [...months.entries()].filter(([k]) => k < thisMonth);
    if (earlier.length >= 6 && monthTotal > d) {
      const bigger = earlier.filter(([, v]) => v >= monthTotal).sort((x, y) => y[0] - x[0])[0];
      const monthName = (k: number) => `${MONTH[k % 12]} ${Math.floor(k / 12)}`;
      if (!bigger) add(3, `Biggest month of ${ACTIVITY[kind]} yet: ${km(monthTotal)} km.`);
      else if (thisMonth - bigger[0] >= 6) add(4, `Biggest month of ${ACTIVITY[kind]} since ${monthName(bigger[0])}: ${km(monthTotal)} km.`);
    }

    // Volume over the last 7 days, compared with every earlier 7-day window ending on a workout.
    const weekSum = (end: number) => sameSport.filter((w) => w.e > end - 7 * DAY && w.e <= end).reduce((a, w) => a + (w.distM ?? 0), 0);
    const thisWeek = weekSum(input.startMs) + d;
    const biggerWeek = sameSport.filter((w) => w.e < input.startMs - 7 * DAY && weekSum(w.e) >= thisWeek).sort((a, b) => b.e - a.e)[0];
    if (biggerWeek && input.startMs - biggerWeek.e >= 28 * DAY && thisWeek > d) add(4, `${km(thisWeek)} km of ${ACTIVITY[kind]} in 7 days, the most since ${date(biggerWeek.e)}.`);

    // Climbing, in Eiffel Towers.
    if (climb !== null && climb >= EIFFEL_M) add(5, `Climbed ${(climb / EIFFEL_M).toFixed(1)}× the height of the Eiffel Tower.`);

    const splits = kind === 'run' || kind === 'walk' || kind === 'hike' ? kmSplits(input.track) : [];
    // Negative split: runs of 5 km or more, 2nd half 2–15% faster, and not just because it went downhill.
    if (kind === 'run' && d >= 5000) {
      const h1 = movingSecondsBetween(input.track, 0, d / 2), h2 = movingSecondsBetween(input.track, d / 2, d);
      const a0 = altAt(input.track, 0), aMid = altAt(input.track, d / 2), aEnd = altAt(input.track, d);
      const downhillBias = a0 !== null && aMid !== null && aEnd !== null ? ((aMid - a0) - (aEnd - aMid)) / (d / 2000) : 0;
      if (h1 && h2) {
        const gain = (h1 - h2) / h1;
        const perKm = (h1 - h2) / (d / 2000);
        if (gain >= 0.02 && gain <= 0.15 && downhillBias <= 5 && perKm >= 5) add(5, `2nd half ${Math.round(perKm)} s/km faster than the 1st.`);
      }
    }
    // Even pacing: 5+ full km, every split within 6 s/km of the average.
    let even = false;
    if (kind === 'run' && splits.length >= 5) {
      const avg = splits.reduce((a, b) => a + b, 0) / splits.length;
      const spread = Math.max(...splits.map((s) => Math.abs(s - avg)));
      if (spread <= 6) { even = true; add(5, `All ${splits.length} km splits within ${Math.max(1, Math.round(spread))} s of ${pace(avg)}.`); }
    }

    // This year's distance passing a round number (500 km on foot, 1,000 km riding, 25 km swimming).
    const yearBeforeKm = thisYear.reduce((a, w) => a + (w.distM ?? 0), 0) / 1000, yearAfterKm = yearBeforeKm + d / 1000;
    const yearStep = kind === 'ride' ? 1000 : kind === 'swim' ? 25 : 500;
    const passedYear = Math.floor(yearBeforeKm / yearStep) < Math.floor(yearAfterKm / yearStep);
    if (passedYear) add(1.5, `Passed ${thousands(Math.floor(yearAfterKm / yearStep) * yearStep)} km of ${ACTIVITY[kind]} in ${here.year}.`);
    // This year's distance.
    else if (yearCount >= 3) add(7, `${thousands(thisYear.reduce((a, w) => a + (w.distM ?? 0), 0) / 1000 + d / 1000)} km of ${ACTIVITY[kind]} in ${here.year}.`);

    // Fastest km, as a dependable fallback (says nothing new after even pacing).
    if ((kind === 'run' || kind === 'walk' || kind === 'hike') && splits.length >= 2 && !even) {
      const best = Math.min(...splits);
      add(8, `Fastest km: ${pace(best)} (km ${splits.indexOf(best) + 1}).`);
    }
    if (kind === 'ride' && !input.indoor) add(8, `Average ${((d / 1000) / (elapsed / 3_600_000)).toFixed(1)} km/h.`);
  }

  // How often: counts in the last 7 days, or the gap since the last one.
  const lastWeek = sameSport.filter((w) => w.s > input.startMs - 7 * DAY).length + 1;
  const previous = [...sameSport].sort((a, b) => b.s - a.s)[0];
  if (lastWeek >= 3) add(6, `${ordinal(lastWeek)} ${noun} in 7 days.`);
  else if (previous && input.startMs - previous.s >= 14 * DAY) add(6, `First ${noun} in ${Math.round((input.startMs - previous.s) / DAY)} days.`);
  // Always something to say: average pace on foot, else how many in 30 days.
  if (!found.length) {
    if (distanceSport && (kind === 'run' || kind === 'walk' || kind === 'hike')) add(9, `Average ${pace(elapsed / 1000 / (dist! / 1000))}.`);
    else add(9, `${ordinal(sameSport.filter((w) => w.s > input.startMs - 30 * DAY).length + 1)} ${noun} in 30 days.`);
  }

  const insights = found.map((x, i) => ({ ...x, i })).sort((x, y) => x.p - y.p || x.i - y.i).map((x) => x.text);
  const top = insights.slice(0, 2);
  return { name: name.slice(0, 100), description: top.length ? `${KROK_PREFIX}${top.join(' ')}` : null };
}
