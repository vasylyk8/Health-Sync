import { describe, expect, it } from 'vitest';
import { parseProductEvent } from '../../src/analytics/events.js';
import { regionBucket } from '../../src/analytics/contract.js';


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

describe('buttons, session length and sync trigger', () => {
  it('accepts only the fixed lists', () => {
    expect(parseProductEvent({ name: 'action_tapped', action: 'setup_allow_claude', appVersion: '1.2.5' })).toEqual({ name: 'action_tapped', action: 'setup_allow_claude', appVersion: '1.2.5' });
    expect(parseProductEvent({ name: 'app_backgrounded', length: '1m_5m' })).toEqual({ name: 'app_backgrounded', length: '1m_5m' });
    expect(parseProductEvent({ name: 'sync_finished', outcome: 'success', durationMs: 10, trigger: 'pull' })).toMatchObject({ trigger: 'pull' });
    expect(parseProductEvent({ name: 'sync_finished', outcome: 'success', durationMs: 10 })).not.toHaveProperty('trigger');
  });

  it('refuses free text, unknown values and fields on the wrong event', () => {
    expect(() => parseProductEvent({ name: 'action_tapped', action: 'typed: my resting HR is 48' })).toThrow(/action/);
    expect(() => parseProductEvent({ name: 'action_tapped' })).toThrow(/action/);
    expect(() => parseProductEvent({ name: 'action_tapped', action: 'help', screen: 'home' })).toThrow(/does not accept screen/);
    expect(() => parseProductEvent({ name: 'screen_viewed', screen: 'home', action: 'help' })).toThrow(/does not accept action/);
    expect(() => parseProductEvent({ name: 'app_backgrounded', length: '37s' })).toThrow(/length/);
    expect(() => parseProductEvent({ name: 'app_opened', length: 'under_10s' })).toThrow(/does not accept length/);
    expect(() => parseProductEvent({ name: 'sync_finished', outcome: 'success', durationMs: 10, trigger: 'cron' })).toThrow(/trigger/);
    expect(() => parseProductEvent({ name: 'app_opened', trigger: 'open' })).toThrow(/does not accept trigger/);
    expect(() => parseProductEvent({ name: 'strava_connect_started', action: 'help' })).toThrow();
  });
});
