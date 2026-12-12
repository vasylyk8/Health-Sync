import { describe, expect, it } from 'vitest';
import { activeDays, MAX_FEEDBACK_CHARS, parseFeedback, TOP_USER_MIN_DAYS } from '../../src/feedback/feedback.js';

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 10, 18);

describe('parseFeedback', () => {
  it('accepts a message, trims it and keeps an optional reply email and app version', () => {
    expect(parseFeedback({ kind: 'message', text: '  Please add Garmin  ', replyEmail: ' a@b.co ', appVersion: '1.3.0' }))
      .toEqual({ kind: 'message', text: 'Please add Garmin', replyEmail: 'a@b.co', appVersion: '1.3.0' });
    expect(parseFeedback({ kind: 'top_user', text: 'Weekly summary', replyEmail: '' })).toEqual({ kind: 'top_user', text: 'Weekly summary' });
  });

  it('refuses empty or too long text, bad emails, unknown kinds and fields', () => {
    expect(() => parseFeedback({ kind: 'message', text: '   ' })).toThrow(/Write a message/);
    expect(() => parseFeedback({ kind: 'message', text: 'x'.repeat(MAX_FEEDBACK_CHARS + 1) })).toThrow(/at most/);
    expect(() => parseFeedback({ kind: 'message', text: 'hi', replyEmail: 'not an email' })).toThrow(/email/);
    expect(() => parseFeedback({ kind: 'survey', text: 'hi' })).toThrow(/kind/);
    expect(() => parseFeedback({ kind: 'message', text: 'hi', uid: 'x' })).toThrow(/Unsupported field/);
    expect(() => parseFeedback({ kind: 'message', text: 'hi', appVersion: '<b>' })).toThrow(/appVersion/);
    expect(() => parseFeedback(null)).toThrow();
  });
});

describe('activeDays (top user)', () => {
  const at = (daysAgo: number, hour = 12) => Date.UTC(2026, 11, 10 - daysAgo, hour);
  it('counts distinct days with a successful call in the last 14 days', () => {
    const calls = [at(0), at(0, 14), at(3), at(13), { at: at(14), ok: true }].map((c) => typeof c === 'number' ? { at: c, ok: true } : c);
    expect(activeDays(calls, now, 'UTC')).toBe(3);
  });

  it('ignores failed calls', () => {
    expect(activeDays([{ at: at(1), ok: false }, { at: at(2), ok: true }], now, 'UTC')).toBe(1);
  });

  it('uses the person\'s time zone for calendar days', () => {
    // 03:00 and 05:00 UTC are the same UTC day but different days in Toronto (UTC-5).
    const calls = [{ at: Date.UTC(2026, 11, 9, 3), ok: true }, { at: Date.UTC(2026, 11, 9, 6), ok: true }];
    expect(activeDays(calls, now, 'UTC')).toBe(1);
    expect(activeDays(calls, now, 'America/Toronto')).toBe(2);
    expect(activeDays(calls, now, 'Not/AZone')).toBe(1);
  });

  it('one long session is not a top user; three separate days are', () => {
    const burst = [0, 1, 2, 3, 4, 5].map((m) => ({ at: at(1) + m * 60_000, ok: true }));
    expect(activeDays(burst, now, 'UTC')).toBeLessThan(TOP_USER_MIN_DAYS);
    expect(activeDays([1, 5, 9].map((d) => ({ at: now - d * DAY, ok: true })), now, 'UTC')).toBe(TOP_USER_MIN_DAYS);
  });
});
