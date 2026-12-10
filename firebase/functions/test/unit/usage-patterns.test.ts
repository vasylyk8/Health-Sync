import { describe, expect, it } from 'vitest';
import { summarizeQuestions } from '../../src/insights/owner.js';

const MIN = 60_000;

describe('usage_patterns question counting', () => {
  it('groups calls under 3 minutes apart into one question, like usage_overview', () => {
    const r = summarizeQuestions([
      { uid: 'a', at: 0, ok: true, topic: 'workouts' },
      { uid: 'a', at: 1 * MIN, ok: true, topic: 'workout_analysis' },
      { uid: 'a', at: 2 * MIN, ok: true, topic: 'workout_analysis' },
      { uid: 'a', at: 30 * MIN, ok: true, topic: 'sleep' },
      { uid: 'b', at: 0, ok: true, topic: 'sleep' },
    ]);
    expect(r.questions).toBe(3);
    expect(r.activePeople).toBe(2);
    expect(r.perPerson.get('a')).toBe(2);
    expect(r.topics).toMatchObject({ workouts: 1, workout_analysis: 1, sleep: 2 });
  });

  it('counts a question once per topic, ignores topics of failed calls and keeps untagged questions apart', () => {
    const r = summarizeQuestions([
      { uid: 'a', at: 0, ok: false, topic: 'race' },
      { uid: 'a', at: 10 * MIN, ok: true },
      { uid: 'b', at: 0, ok: false, topic: 'sleep' },
    ]);
    expect(r.questions).toBe(3);
    expect(r.topics.race).toBe(0);
    expect(r.untagged).toBe(1);
    expect(r.activePeople).toBe(1);
  });
});
