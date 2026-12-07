import { describe, expect, it } from 'vitest';
import { AccountError, parseProfile } from '../../src/account.js';
import { parseProductEvent } from '../../src/analytics/events.js';
import { regionBucket } from '../../src/analytics/contract.js';

const ok = { sport: 'running', goal: 'race', noticeVersion: '2026-12' };

describe('parseProfile', () => {
  it('accepts fixed choices, one of them, or null to remove', () => {
    expect(parseProfile(ok)).toEqual(ok);
    expect(parseProfile({ sport: 'cycling', noticeVersion: '2026-12' })).toEqual({ sport: 'cycling', goal: null, noticeVersion: '2026-12' });
    expect(parseProfile({ goal: 'fitness', sport: null, noticeVersion: '2026-12' })).toEqual({ sport: null, goal: 'fitness', noticeVersion: '2026-12' });
    expect(parseProfile(null)).toBeNull();
  });
  it.each([
    [{ ...ok, sport: 'Running' }], [{ ...ok, sport: 'marathons are my life' }], [{ ...ok, goal: 'lose weight' }],
    [{ noticeVersion: '2026-12' }], [{ ...ok, noticeVersion: '2020-01' }], [{ sport: 'running', goal: 'race' }],
    [{ ...ok, age: 40 }], [{ ...ok, note: 'free text' }], [[]], ['running'], [5], [undefined],
  ])('rejects %j', (payload) => {
    expect(() => parseProfile(payload)).toThrow(AccountError);
  });
});

describe('device_reported event', () => {
  it('keeps only the region bucket and the iOS major version', () => {
    expect(parseProductEvent({ name: 'device_reported', region: 'DE', osMajor: 18, appVersion: '1.4.0' })).toEqual({ name: 'device_reported', region: 'eu_eea', osMajor: 18, appVersion: '1.4.0' });
    expect(parseProductEvent({ name: 'device_reported', region: 'GB', osMajor: 26 }).region).toBe('uk');
    expect(parseProductEvent({ name: 'device_reported', region: 'CA', osMajor: 17 }).region).toBe('north_america');
    expect(parseProductEvent({ name: 'device_reported', region: 'JP', osMajor: 17 }).region).toBe('other');
    expect(JSON.stringify(parseProductEvent({ name: 'device_reported', region: 'DE', osMajor: 18 }))).not.toContain('DE');
    expect(['NO', 'IS', 'LI', 'IE'].map(regionBucket)).toEqual(['eu_eea', 'eu_eea', 'eu_eea', 'eu_eea']);
  });
  it.each([
    [{ name: 'device_reported', region: 'Germany', osMajor: 18 }], [{ name: 'device_reported', region: 'de', osMajor: 18 }],
    [{ name: 'device_reported', region: 'DEU', osMajor: 18 }], [{ name: 'device_reported', osMajor: 18 }],
    [{ name: 'device_reported', region: 'DE' }], [{ name: 'device_reported', region: 'DE', osMajor: 12 }],
    [{ name: 'device_reported', region: 'DE', osMajor: 18.5 }], [{ name: 'device_reported', region: 'DE', osMajor: 100 }],
    [{ name: 'device_reported', region: 'DE', osMajor: 18, model: 'iPhone16,2' }],
    [{ name: 'device_reported', region: 'DE', osMajor: 18, outcome: 'success' }],
    [{ name: 'app_opened', region: 'DE' }], [{ name: 'sync_finished', outcome: 'success', durationMs: 1, osMajor: 18 }],
  ])('rejects %j', (payload) => {
    expect(() => parseProductEvent(payload)).toThrow();
  });
});
