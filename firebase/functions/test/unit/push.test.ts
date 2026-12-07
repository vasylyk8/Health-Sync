import { describe, expect, it } from 'vitest';
import { parsePushSettings } from '../../src/push/push.js';

const token = 'a'.repeat(40) + ':APA91b_x-y';

describe('parsePushSettings', () => {
  it('accepts the three switches and an optional token', () => {
    expect(parsePushSettings({ token, sync: true, workout: true, news: false })).toEqual({ token, sync: true, workout: true, news: false });
    expect(parsePushSettings({ token: null, sync: false, workout: false, news: false })).toMatchObject({ token: null });
    expect(parsePushSettings({ sync: true, workout: false, news: false })).not.toHaveProperty('token');
  });
  it('refuses missing switches, unknown fields and bad tokens', () => {
    expect(() => parsePushSettings({ sync: true, workout: true })).toThrow(/news/);
    expect(() => parsePushSettings({ sync: true, workout: true, news: false, email: 'x' })).toThrow(/Unsupported/);
    expect(() => parsePushSettings({ token: 'short', sync: true, workout: true, news: false })).toThrow(/token/);
    expect(() => parsePushSettings({ token: 'x'.repeat(40) + ' <b>', sync: true, workout: true, news: false })).toThrow(/token/);
  });
});
