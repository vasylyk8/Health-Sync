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
