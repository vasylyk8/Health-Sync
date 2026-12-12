import { describe, expect, it } from 'vitest';
import { ascent, describeWorkout, kmSplits, type DescribeInput, type PastWorkout, type TrackPoint } from '../../src/strava/describe.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 12);

/** A steady track: one point per second over `km`, at `secPerKm` (second half optionally faster), altitude from `alt`. */
function track(km: number, secPerKm: number, opts: { secondHalfSecPerKm?: number; alt?: (m: number) => number | null } = {}): { pts: TrackPoint[]; ms: number } {
  const pts: TrackPoint[] = [];
  let t = NOW - 3 * 3_600_000, d = 0;
  const total = km * 1000;
  while (d < total) {
    pts.push({ t, d, alt: opts.alt ? opts.alt(d) : null });
    const pace = opts.secondHalfSecPerKm && d >= total / 2 ? opts.secondHalfSecPerKm : secPerKm;
    d = Math.min(total, d + 1000 / pace);
    t += 1000;
  }
  pts.push({ t, d: total, alt: opts.alt ? opts.alt(total) : null });
  return { pts, ms: t - pts[0]!.t };
}

function input(over: Partial<DescribeInput> & { km?: number; secPerKm?: number } = {}): DescribeInput {
  const km = over.km ?? 8, tr = track(km, over.secPerKm ?? 330);
  const start = tr.pts[0]!.t;
  return { actName: 'Running', indoor: false, startMs: start, endMs: start + tr.ms, distM: km * 1000, track: tr.pts, history: [], timeZone: 'Europe/Kyiv', ...over };
}

const run = (daysAgo: number, km: number, minutes = km * 5.5, over: Partial<PastWorkout> = {}): PastWorkout => {
  const s = NOW - daysAgo * DAY;
  return { s, e: s + minutes * 60_000, actName: 'Running', indoor: false, distM: km * 1000, ...over };
};

describe('Strava titles', () => {
  it('says sport and distance, with no effort words or heart rate', () => {
    const d = describeWorkout(input(), NOW);
    expect(d.name).toBe('Run · 8.0 km');
    expect(`${d.name} ${d.description}`).not.toMatch(/easy|tempo|zone|bpm|heart/i);
  });

  it('calls it long only against the person\'s own recent runs', () => {
    const history = [run(3, 8), run(6, 9), run(10, 10), run(13, 8), run(17, 7)];
    expect(describeWorkout(input({ km: 21, history }), NOW).name).toBe('Long Run · 21.0 km');
    expect(describeWorkout(input({ km: 21 }), NOW).name).toBe('Run · 21.0 km'); // no history: no claim
    expect(describeWorkout(input({ km: 12, history }), NOW).name).toBe('Run · 12.0 km'); // under 15 km
  });

  it('calls it hilly from real climbing, not altitude noise', () => {
    const hills = track(10, 330, { alt: (m) => 100 + 60 * Math.abs(Math.sin(m / 700)) });
    const noisy = track(10, 330, { alt: (m) => 100 + (Math.floor(m) % 2) * 2 });
    const hilly = describeWorkout(input({ km: 10, track: hills.pts, endMs: hills.pts[0]!.t + hills.ms }), NOW).name;
    expect(hilly).toMatch(/^Hilly Run · 10\.0 km \(\+\d+ m\)$/);
    expect(describeWorkout(input({ km: 10, track: noisy.pts }), NOW).name).toBe('Run · 10.0 km');
    expect(ascent(noisy.pts)).toBe(0);
  });

  it('names indoor and non-distance workouts plainly', () => {
    expect(describeWorkout(input({ indoor: true }), NOW).name).toBe('Treadmill Run · 8.0 km');
    const strength = describeWorkout({ ...input(), actName: 'Traditional Strength Training', distM: null, track: [], endMs: input().startMs + 45 * 60_000 }, NOW);
    expect(strength.name).toBe('Strength · 45 min');
    expect(strength.description).toMatch(/^🐊 Synced with KROK: 1st strength session in 30 days\.$/);
  });
});

describe('The KROK line', () => {
  it('always starts with "🐊 Synced with KROK:" and keeps at most two insights', () => {
    const d = describeWorkout(input(), NOW);
    expect(d.description).toMatch(/^🐊 Synced with KROK: /);
    expect((d.description!.match(/\./g) ?? []).length).toBeLessThanOrEqual(4);
  });

  it('says longest since a date only when that date is at least 30 days back', () => {
    const history = [run(80, 22), run(10, 8), run(5, 9)];
    const d = describeWorkout(input({ km: 21, history }), NOW);
    expect(d.description).toMatch(/Longest run since \d+ \w+\./);
    const recent = describeWorkout(input({ km: 21, history: [run(10, 22)] }), NOW);
    expect(recent.description).not.toMatch(/Longest/);
  });

  it('counts two apps recording one run once', () => {
    const a = run(40, 21), b = { ...run(40, 21.2), s: a.s + 60_000, e: a.e + 60_000 };
    const d = describeWorkout(input({ km: 21, history: [a, b, run(3, 8)] }), NOW);
    expect(d.description).toMatch(/Longest run since/);
  });

  it('notices a negative split, but not on a downhill finish', () => {
    const neg = track(10, 330, { secondHalfSecPerKm: 310 });
    const d = describeWorkout(input({ km: 10, track: neg.pts, endMs: neg.pts[0]!.t + neg.ms }), NOW);
    expect(d.description).toMatch(/2nd half 20 s\/km faster than the 1st\./);
    const downhill = track(10, 330, { secondHalfSecPerKm: 310, alt: (m) => (m < 5000 ? 200 : 200 - (m - 5000) / 25) });
    const dd = describeWorkout(input({ km: 10, track: downhill.pts, endMs: downhill.pts[0]!.t + downhill.ms }), NOW);
    expect(dd.description).not.toMatch(/2nd half/);
  });

  it('notices even pacing and the fastest km', () => {
    const d = describeWorkout(input({ km: 8, secPerKm: 300 }), NOW);
    expect(d.description).toMatch(/All 8 km splits within 1 s of 5:0\d\/km\./);
    expect(d.description).not.toMatch(/Fastest km/);
    const uneven = track(6, 300, { secondHalfSecPerKm: 270 });
    expect(describeWorkout(input({ km: 6, track: uneven.pts, endMs: uneven.pts[0]!.t + uneven.ms }), NOW).description).toMatch(/Fastest km: 4:3\d\/km \(km \d\)\./);
    expect(kmSplits(track(3, 300).pts)).toHaveLength(3);
  });

  it('says how often only from same-sport workouts', () => {
    const history = [run(1, 5), run(3, 5), { ...run(2, 30), actName: 'Cycling' }];
    expect(describeWorkout(input({ km: 3, history }), NOW).description).toMatch(/3rd run in 7 days\./);
  });

  it('formats dates in the workout\'s time zone, with the year only when it differs', () => {
    const lastYear = describeWorkout(input({ km: 21, history: [run(400 - 40, 22), run(3, 8)] }), NOW);
    expect(lastYear.description).toMatch(/since \d+ \w+ 2025\./);
  });
});

describe('Strava lifetime and calendar insights', () => {
  const insightsOf = (d: { description: string | null }) => d.description ?? '';

  it('marks a lifetime distance passing a round number, with a marathon comparison', () => {
    // 247 km before (one run every 2 days), then 8 km: passes 250 km.
    const history = Array.from({ length: 38 }, (_, i) => run(400 - i * 2, 6.5));
    const d = describeWorkout(input({ history }), NOW);
    expect(insightsOf(d)).toMatch(/Passed 250 km of running \(6 marathons’ worth\)\./);
  });

  it('marks the 100th run recorded and puts it first', () => {
    const history = Array.from({ length: 99 }, (_, i) => run(5 + i * 3, 5));
    expect(insightsOf(describeWorkout(input({ km: 5, history }), NOW))).toMatch(/^🐊 Synced with KROK: 100th run recorded\./);
  });

  it('counts weeks in a row', () => {
    const history = Array.from({ length: 12 }, (_, i) => run(7 * (i + 1), 5));
    expect(insightsOf(describeWorkout(input({ km: 5, history }), NOW))).toMatch(/Running every week for 13 weeks\./);
  });

  it('says "yet" only with a year or more of history', () => {
    const history = Array.from({ length: 30 }, (_, i) => run(20 + i * 14, 10));
    expect(insightsOf(describeWorkout(input({ km: 21, history }), NOW))).toMatch(/Longest run yet\./);
    const short = Array.from({ length: 10 }, (_, i) => run(20 + i * 20, 10));
    expect(insightsOf(describeWorkout(input({ km: 21, history: short }), NOW))).not.toMatch(/yet/);
  });

  it('finds the biggest month', () => {
    // 6 earlier months of 40 km, then 3 runs earlier this month (10 Dec): 30 km + 21 km today.
    const earlier = Array.from({ length: 24 }, (_, i) => run(40 + i * 7.5, 10));
    const thisMonth = [run(2, 10), run(5, 10), run(8, 10)];
    expect(insightsOf(describeWorkout(input({ km: 21, history: [...earlier, ...thisMonth] }), NOW))).toMatch(/Biggest month of running/);
  });

  it('compares big climbs with the Eiffel Tower', () => {
    const hills = track(20, 330, { alt: (m) => 100 + 150 * Math.abs(Math.sin(m / 1500)) });
    const d = describeWorkout({ ...input({ km: 20, track: hills.pts, endMs: hills.pts[0]!.t + hills.ms }), history: [] }, NOW);
    expect(insightsOf(d)).toMatch(/Climbed \d\.\d× the height of the Eiffel Tower\./);
  });

  it('gives strength sessions hours and yearly counts, never weights', () => {
    const lift = (daysAgo: number): PastWorkout => ({ ...run(daysAgo, 0, 50), actName: 'Traditional Strength Training', distM: null });
    const history = Array.from({ length: 10 }, (_, i) => lift(3 + i * 4));
    const d = describeWorkout({ ...input(), actName: 'Traditional Strength Training', distM: null, track: [], endMs: input().startMs + 45 * 60_000, history }, NOW);
    expect(d.description).toMatch(/strength sessions in 2026|strength session in 7 days|every week/);
    expect(d.description).not.toMatch(/kg|1RM|reps/);
  });
});

describe('Strava yearly totals', () => {
  it('marks this year passing a round number', () => {
    // 1,995 km so far this year (150 runs of 13.3 km), 260 km last year, then 12 km on 10 Dec: the year passes 2,000.
    const history = [...Array.from({ length: 150 }, (_, i) => run(1 + i * 2.2, 13.3)), ...Array.from({ length: 26 }, (_, i) => run(400 + i * 3, 10))];
    expect(describeWorkout(input({ km: 12, history }), NOW).description).toMatch(/Passed 2,000 km of running in 2026\./);
  });
});
