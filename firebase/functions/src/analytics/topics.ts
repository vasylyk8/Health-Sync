/**
 * Coarse topic of an assistant question, worked out from the tool name and a few allowlisted argument values.
 * Only the topic is stored in the access log: never the arguments, dates or any free text.
 */
export const TOPICS = ['workouts', 'workout_analysis', 'training_load', 'race', 'recovery', 'sleep', 'heart', 'activity', 'body', 'nutrition', 'profile', 'other'] as const;
export type Topic = (typeof TOPICS)[number];

const BY_TOOL: Record<string, Topic> = {
  get_workouts: 'workouts', get_workout: 'workouts',
  get_workout_series: 'workout_analysis', get_workout_route: 'workout_analysis', workout_splits: 'workout_analysis', workout_hr_zones: 'workout_analysis',
  workout_hr_drift: 'workout_analysis', workout_best_efforts: 'workout_analysis', workout_elevation: 'workout_analysis',
  get_training_load: 'training_load', assess_race_readiness: 'race', get_race_goal: 'race', get_recovery: 'recovery',
  get_nutrition_log: 'nutrition', get_profile: 'profile',
  // Training plan tools count as workout questions (no new topic in the analytics contract).
  get_planned_workouts: 'workouts', compare_plan_to_actual: 'workouts', compare_workout_intervals: 'workouts',
};

const OF_METRIC: [RegExp, Topic][] = [
  [/^sleep/, 'sleep'],
  [/^(restingHr|hr[A-Z]|hrv|walkingHrAvg|vo2max|spo2|respiratory|HeartRate)/, 'heart'],
  [/^(bodyMass|bodyFat|leanMass|bmi|height|waist|bodyTemp)/, 'body'],
  [/^(steps|StepCount|flights|activeKcal|basalKcal|exerciseMin|standMin|moveMin)|DistanceM$/, 'activity'],
];
const OF_GROUP: Record<string, Topic> = { sleep: 'sleep', heart: 'heart', activity: 'activity', body: 'body', nutrition: 'nutrition' };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);

/** The topic of one tool call. Daily and hourly series take the most common topic of the metrics or groups asked for. */
export function topicOf(tool: string, args: unknown): Topic {
  const fixed = BY_TOOL[tool];
  if (fixed) return fixed;
  if (tool !== 'get_daily_context' && tool !== 'get_hourly_series') return 'other';
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const votes = new Map<Topic, number>();
  const vote = (t: Topic | undefined) => t && votes.set(t, (votes.get(t) ?? 0) + 1);
  for (const g of strings(a.groups)) vote(OF_GROUP[g]);
  for (const m of [...strings(a.metrics), ...strings(a.series)]) vote(OF_METRIC.find(([re]) => re.test(m))?.[1]);
  let best: Topic = 'other', n = 0;
  for (const [t, c] of votes) if (c > n) [best, n] = [t, c];
  return best;
}
