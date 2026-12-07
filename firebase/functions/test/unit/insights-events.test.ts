import { describe, expect, it } from 'vitest';
import { parseProductEvent } from '../../src/analytics/events.js';
import { topicOf } from '../../src/analytics/topics.js';

describe('topicOf', () => {
  it('maps tools to coarse topics', () => {
    expect(topicOf('get_workouts', { activity: 'running', start_date: '2026-01-01' })).toBe('workouts');
    expect(topicOf('workout_splits', {})).toBe('workout_analysis');
    expect(topicOf('assess_race_readiness', {})).toBe('race');
    expect(topicOf('something_new', {})).toBe('other');
  });
  it('takes the topic of daily and hourly series from their metrics or groups', () => {
    expect(topicOf('get_daily_context', { groups: ['sleep'] })).toBe('sleep');
    expect(topicOf('get_daily_context', { metrics: ['restingHr', 'hrv', 'steps'] })).toBe('heart');
    expect(topicOf('get_daily_context', { metrics: ['bodyMassKg'] })).toBe('body');
    expect(topicOf('get_hourly_series', { series: 'StepCount' })).toBe('activity');
    expect(topicOf('get_daily_context', {})).toBe('other');
    expect(topicOf('get_daily_context', null)).toBe('other');
  });
  it('returns only enum values, never argument text', () => {
    expect(topicOf('get_daily_context', { metrics: ['my secret note'] })).toBe('other');
  });
});

describe('new product events', () => {
  it('accept exactly one allowlisted enum property', () => {
    expect(parseProductEvent({ name: 'screen_viewed', screen: 'insights' })).toEqual({ name: 'screen_viewed', screen: 'insights' });
    expect(parseProductEvent({ name: 'notification_opened', type: 'workout' })).toMatchObject({ type: 'workout' });
    expect(parseProductEvent({ name: 'exit_reason', reason: 'privacy' })).toMatchObject({ reason: 'privacy' });
    expect(parseProductEvent({ name: 'notifications_answered', answer: 'allowed_with_news' })).toMatchObject({ answer: 'allowed_with_news' });
  });
  it('refuse missing, unknown or mismatched values', () => {
    expect(() => parseProductEvent({ name: 'screen_viewed' })).toThrow(/screen/);
    expect(() => parseProductEvent({ name: 'screen_viewed', screen: 'secret' })).toThrow(/screen/);
    expect(() => parseProductEvent({ name: 'exit_reason', reason: 'free text here' })).toThrow(/reason/);
    expect(() => parseProductEvent({ name: 'screen_viewed', screen: 'home', reason: 'other' })).toThrow(/does not accept reason/);
    expect(() => parseProductEvent({ name: 'app_opened', screen: 'home' })).toThrow(/does not accept screen/);
    expect(() => parseProductEvent({ name: 'screen_viewed', screen: 'home', durationMs: 5 })).toThrow(/accepts only/);
  });
});
