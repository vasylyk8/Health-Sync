import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { featureOfferedTo, insightsAskAgain, insightsOfferedTo, parseInsightsConsent } from '../../src/account.js';
import { INSIGHTS_CURRENT_NOTICE, INSIGHTS_NOTICE_VERSIONS } from '../../src/analytics/contract.js';

const notice = INSIGHTS_NOTICE_VERSIONS[0];

describe('parseInsightsConsent', () => {
  it('accepts a yes with a current notice version', () => {
    expect(parseInsightsConsent({ answer: 'yes', noticeVersion: notice, appVersion: '1.4.0' })).toEqual({ answer: 'yes', noticeVersion: notice, appVersion: '1.4.0' });
  });

  it('refuses a yes without, or with an old, notice version', () => {
    expect(() => parseInsightsConsent({ answer: 'yes' })).toThrow(/notice/);
    expect(() => parseInsightsConsent({ answer: 'yes', noticeVersion: '2020-01' })).toThrow(/notice/);
  });

  it('drops the notice version from not now and off', () => {
    expect(parseInsightsConsent({ answer: 'not_now', noticeVersion: notice })).toEqual({ answer: 'not_now' });
    expect(parseInsightsConsent({ answer: 'off' })).toEqual({ answer: 'off' });
  });

  it('refuses unknown fields, answers and malformed app versions', () => {
    expect(() => parseInsightsConsent({ answer: 'off', extra: 1 })).toThrow(/Unsupported field/);
    expect(() => parseInsightsConsent({ answer: 'maybe' })).toThrow(/answer/);
    expect(() => parseInsightsConsent({ answer: 'off', appVersion: '<script>' })).toThrow(/appVersion/);
    expect(() => parseInsightsConsent(null)).toThrow();
    expect(() => parseInsightsConsent([])).toThrow();
  });
});

describe('insightsAskAgain', () => {
  const now = Date.UTC(2026, 11, 7);
  it('never asks while the feature is off on the server', () => {
    expect(insightsAskAgain(undefined, false, now)).toBe(false);
  });
  it('asks someone who was never asked', () => {
    expect(insightsAskAgain(undefined, true, now)).toBe(true);
  });
  it('does not ask someone who said yes to the current notice', () => {
    expect(insightsAskAgain({ on: true, at: now, noticeVersion: INSIGHTS_CURRENT_NOTICE }, true, now)).toBe(false);
  });
  it('shows an updated notice once to someone who said yes to an older one', () => {
    expect(insightsAskAgain({ on: true, at: now, noticeVersion: '2026-12' }, true, now)).toBe(true);
    expect(insightsAskAgain({ on: true, at: now, noticeVersion: '2026-12', noticeSeen: INSIGHTS_CURRENT_NOTICE }, true, now)).toBe(false);
  });
  it('asks at sign-up, then from day 7, 14 and 30 after sign-up, a week apart, then never', () => {
    const signup = now, D = 86_400_000;
    const after = (declines: number, declinedAt: number) => ({ on: false, at: declinedAt, declines, declinedAt });
    expect(insightsAskAgain(undefined, true, signup, signup)).toBe(true);
    expect(insightsAskAgain(after(1, signup), true, signup + 6 * D, signup)).toBe(false);
    expect(insightsAskAgain(after(1, signup), true, signup + 7 * D, signup)).toBe(true);
    expect(insightsAskAgain(after(2, signup + 7 * D), true, signup + 13 * D, signup)).toBe(false);
    expect(insightsAskAgain(after(2, signup + 7 * D), true, signup + 14 * D, signup)).toBe(true);
    expect(insightsAskAgain(after(3, signup + 14 * D), true, signup + 29 * D, signup)).toBe(false);
    expect(insightsAskAgain(after(3, signup + 14 * D), true, signup + 30 * D, signup)).toBe(true);
    expect(insightsAskAgain(after(4, signup + 30 * D), true, signup + 400 * D, signup)).toBe(false);
  });
  it('never asks twice within a week, even for someone who signed up long ago', () => {
    const signup = now - 100 * 86_400_000;
    expect(insightsAskAgain({ on: false, at: now, declines: 1, declinedAt: now }, true, now + 86_400_000, signup)).toBe(false);
    expect(insightsAskAgain({ on: false, at: now, declines: 1, declinedAt: now }, true, now + 7 * 86_400_000, signup)).toBe(true);
  });
  it('never asks someone who turned it off', () => {
    expect(insightsAskAgain({ on: false, at: now, withdrawnAt: now }, true, now + 1000 * 86_400_000)).toBe(false);
  });
});

describe('insightsOfferedTo', () => {
  const label = (uid: string) => createHash('sha256').update(uid).digest('hex').slice(0, 8);
  it('offers to everyone once switched on', () => {
    expect(insightsOfferedTo('anyone', true, '')).toBe(true);
  });
  it('offers only to listed test accounts while switched off', () => {
    expect(insightsOfferedTo('owner-uid', false, `aaaaaaaa, ${label('owner-uid')}`)).toBe(true);
    expect(insightsOfferedTo('someone-else', false, label('owner-uid'))).toBe(false);
    expect(insightsOfferedTo('someone-else', false, '')).toBe(false);
  });
  it('never treats the App Review account as a tester', () => {
    expect(insightsOfferedTo('krok-reviewer-directory', false, label('krok-reviewer-directory'))).toBe(false);
  });
});

describe('featureOfferedTo (the Connections switch uses it too)', () => {
  const label = (uid: string) => createHash('sha256').update(uid).digest('hex').slice(0, 8);
  it('offers to everyone once on, otherwise only to listed testers', () => {
    expect(featureOfferedTo('anyone', true, '')).toBe(true);
    expect(featureOfferedTo('someone', false, '')).toBe(false);
    expect(featureOfferedTo('someone', false, `x, ${label('someone')}`)).toBe(true);
  });
});
