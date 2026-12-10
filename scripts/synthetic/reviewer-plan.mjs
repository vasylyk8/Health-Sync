// Sample Final Surge training plan for KROK's dedicated review account only (never a real Final Surge account).
// It covers the week of the reviewer's synthetic workouts (Mon 1 - Sun 7 Jan 2024, Europe/Berlin): the Monday 5 km run
// matches its plan step by step (it was run as a structured workout), the Wednesday intervals were not recorded,
// Tuesday is a rest day. The rows use Final Surge's own
// field names and formats (docs/FINAL_SURGE.md), so the same reader serves them.
// The connection is marked `sample`: it holds no login, the sync never runs for it, and the plan tools say it is a sample.

const SEEN = Date.UTC(2023, 11, 28, 9); // KROK "first saw" the week before it started, like a plan written in advance.

function row(key, date, o) {
  return {
    key, workout_date: `${date}T00:00:00`, workout_time: o.time ?? null, name: o.name ?? null, description: o.notes ?? null,
    workout_status_text: 'Planned', coach_assigned: true, is_race: false, has_actual_data: false,
    Activities: [{ activity_type_name: o.sport, activity_sub_type_name: o.sub ?? null,
      planned_amount: o.km ?? null, planned_amount_type: o.km ? 'km' : null, planned_duration: o.seconds ?? null }],
  };
}
const open = { targetType: 'open', targetLow: '0', targetHigh: '0', targetOption: null, zone: 0, zoneBased: false, targetIsTimeBased: false };
const hr = (low, high) => ({ targetType: 'hr', targetLow: String(low), targetHigh: String(high), targetOption: null, zone: 0, zoneBased: false, targetIsTimeBased: false });
const step = (intensity, o) => ({ type: 'step', intensity, durationType: o.km ? 'DISTANCE' : o.time ? 'TIME' : 'OPEN',
  duration: o.time ?? null, durationDist: o.km ?? null, distUnit: o.km ? 'km' : null, repeats: null, target: [o.target ?? open], comments: o.note ?? null, data: [] });

const INTERVALS = { target_options: [{ name: '5 x 1 km', sport: 'running', target: 'hr', steps: [
  step('WARMUP', { time: '15:00', target: hr(130, 145), note: 'Easy jog, finish with 4 short strides.' }),
  { type: 'repeat', intensity: null, durationType: 'OPEN', duration: null, repeats: 5, target: null, comments: null, data: [
    step('ACTIVE', { km: 1, target: hr(165, 175) }),
    step('REST', { time: '2:00', note: 'Walk or very easy jog.' }),
  ] },
  step('COOLDOWN', { time: '10:00' }),
] }] };

const EASY = { target_options: [{ name: 'Easy 5 km', sport: 'running', target: 'hr', steps: [
  step('WARMUP', { km: 1, target: hr(130, 145) }),
  step('ACTIVE', { km: 3, target: hr(140, 150), note: 'Steady, conversational.' }),
  step('COOLDOWN', { km: 1 }),
] }] };

const PLANS = [
  ['plan-2024-01-01', '2024-01-01', { sport: 'Run', sub: 'Recovery Run', name: 'Easy 5 km', km: 5, seconds: 1800, notes: 'Conversational pace. Keep heart rate under 150.' }, EASY],
  ['plan-2024-01-02', '2024-01-02', { sport: 'Rest Day', name: 'Rest' }],
  ['plan-2024-01-03', '2024-01-03', { sport: 'Run', sub: 'Lactate Threshold', name: 'Intervals 5 x 1 km', seconds: 3300, notes: 'Even effort on every repeat.' }, INTERVALS],
  ['plan-2024-01-05', '2024-01-05', { sport: 'Strength Training', name: 'Core and hips', seconds: 2400 }],
  ['plan-2024-01-07', '2024-01-07', { sport: 'Run', sub: 'Long Run', name: 'Long run', km: 12, seconds: 4500, notes: 'Last 2 km at marathon pace.' }],
];

/** Firestore documents for users/{uid}/integrations/finalsurge and users/{uid}/plannedWorkouts/{key}. */
export function reviewerPlan(now = Date.now()) {
  const plans = PLANS.map(([key, date, o, steps]) => ({
    key, date, listHash: `sample-${key}`, rowJson: JSON.stringify(row(key, date, o)), stepsJson: steps ? JSON.stringify(steps) : null,
    firstSeenAt: SEEN, updatedAt: SEEN, history: [],
  }));
  const connection = {
    provider: 'finalsurge', sample: true, connVersion: 1, login: '', session: null, status: 'ok', errorCode: null, shareWithAI: true,
    connectedAt: SEEN, lastSyncAt: now, lastAttemptAt: now, initialDone: true,
    // Never due: the scheduler only picks connections whose notBefore has passed.
    notBefore: Number.MAX_SAFE_INTEGER, failures: 0, leaseUntil: 0, planned: plans.length,
  };
  return { connection, plans };
}
