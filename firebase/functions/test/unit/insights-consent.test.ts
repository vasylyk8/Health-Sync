import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { insightsAskAgain, insightsOfferedTo, parseInsightsConsent } from '../../src/account.js';
import { INSIGHTS_NOTICE_VERSIONS, INSIGHTS_REASK_MS } from '../../src/analytics/contract.js';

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
  it('does not ask someone who said yes', () => {
    expect(insightsAskAgain({ on: true, at: now }, true, now)).toBe(false);
  });
  it('asks once more 30 days after the first "not now", then never', () => {
    const declined = { on: false, at: now, declines: 1, declinedAt: now };
    expect(insightsAskAgain(declined, true, now + INSIGHTS_REASK_MS - 1)).toBe(false);
    expect(insightsAskAgain(declined, true, now + INSIGHTS_REASK_MS)).toBe(true);
    expect(insightsAskAgain({ ...declined, declines: 2 }, true, now + 10 * INSIGHTS_REASK_MS)).toBe(false);
  });
  it('never asks someone who turned it off', () => {
    expect(insightsAskAgain({ on: false, at: now, withdrawnAt: now }, true, now + 10 * INSIGHTS_REASK_MS)).toBe(false);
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
