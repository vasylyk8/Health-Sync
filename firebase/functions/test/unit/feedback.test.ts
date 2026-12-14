import { describe, expect, it } from 'vitest';
import { parseProductEvent } from '../../src/analytics/events.js';
import { activeDays, MAX_FEEDBACK_CHARS, parseFeedback, peopleCount, snoozeTopUserAsk, summarizeTopUserCard, TOP_USER_MIN_DAYS } from '../../src/feedback/feedback.js';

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

describe('top-user card counts', () => {
  /** Just enough Firestore for snoozeTopUserAsk and recordProductEvent. */
  function fakeDb(user: Record<string, unknown> | null) {
    const docs = new Map<string, Record<string, unknown>>();
    if (user) docs.set('users/u1', user);
    const ref = (path: string) => ({ path, get: async () => ({ exists: docs.has(path), data: () => docs.get(path), get: (k: string) => docs.get(path)?.[k] }) });
    let n = 0;
    const db = {
      collection: (c: string) => ({ doc: (id?: string) => ref(`${c}/${id ?? `auto${n++}`}`) }),
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        get: (r: { get: () => Promise<unknown> }) => r.get(),
        set: (r: { path: string }, v: Record<string, unknown>) => { docs.set(r.path, v); },
        update: (r: { path: string }, v: Record<string, unknown>) => { docs.set(r.path, { ...docs.get(r.path), ...v }); },
      }),
    };
    return { db: db as never, docs, events: () => [...docs].filter(([k]) => k.startsWith('productEvents/')).map(([, v]) => v) };
  }

  it('"Not now" stores a dismissed event with the name and time only, and still snoozes', async () => {
    const f = fakeDb({ generation: 1, deleting: false, analytics: {} });
    await snoozeTopUserAsk(f.db, 'u1', now);
    expect(f.docs.get('users/u1')?.topUserAsk).toEqual({ laterAt: now, laters: 1 });
    const events = f.events();
    expect(events).toHaveLength(1);
    expect(Object.keys(events[0]!).sort()).toEqual(['at', 'expireAt', 'name', 'uid']);
    expect(events[0]).toMatchObject({ name: 'top_user_card_dismissed', at: now });
    expect((events[0]!.expireAt as Date).getTime()).toBe(now + 90 * DAY);
  });

  it('records nothing (and creates no account) when the account does not exist', async () => {
    const f = fakeDb(null);
    await expect(snoozeTopUserAsk(f.db, 'u1', now)).resolves.toEqual({ ok: true });
    expect(f.events()).toHaveLength(0);
    expect(f.docs.has('users/u1')).toBe(false);
  });

  it('a failed event write never fails "Not now"', async () => {
    const f = fakeDb({ generation: 1, deleting: true, analytics: {} });
    await expect(snoozeTopUserAsk(f.db, 'u1', now)).resolves.toEqual({ ok: true });
    expect(f.events()).toHaveLength(0);
  });

  it('the app cannot send the dismissed event itself', () => {
    expect(() => parseProductEvent({ name: 'top_user_card_dismissed' })).toThrow(/server only/);
    expect(() => parseProductEvent({ name: 'top_user_card_dismissed', answer: 'x' }, { server: true })).toThrow();
    expect(parseProductEvent({ name: 'top_user_card_dismissed' }, { server: true })).toEqual({ name: 'top_user_card_dismissed' });
  });

  it('counts distinct people and says "fewer than 5" for 1 to 4', () => {
    expect(peopleCount(0)).toBe(0);
    expect(peopleCount(1)).toBe('fewer than 5');
    expect(peopleCount(4)).toBe('fewer than 5');
    expect(peopleCount(5)).toBe(5);
    const many = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(summarizeTopUserCard({ shown: [...many, 'a', 'a'], sent: ['a'], dismissed: [] }))
      .toEqual({ peopleShown: 6, peopleSentMessage: 'fewer than 5', peopleDismissed: 0 });
    // The same person dismissed twice, or found by both the event and the account's last "Not now", is one person.
    expect(summarizeTopUserCard({ shown: [], sent: [], dismissed: ['a', 'a', 'b', 'c', 'd', 'e'] }).peopleDismissed).toBe(5);
  });

  it('never returns an account id', () => {
    const out = JSON.stringify(summarizeTopUserCard({ shown: ['uid-secret-1', 'uid-secret-2'], sent: ['uid-secret-1'], dismissed: ['uid-secret-2'] }));
    expect(out).not.toContain('uid-secret');
  });
});
