import { describe, expect, it } from 'vitest';
import { canonicalTz } from '../../src/account.js';

describe('canonical time zone', () => {
  it('counts Ukraine as one zone and leaves every other zone alone', () => {
    expect(canonicalTz('Europe/Kiev')).toBe('Europe/Kyiv');
    expect(canonicalTz('Europe/Kyiv')).toBe('Europe/Kyiv');
    expect(canonicalTz('America/Toronto')).toBe('America/Toronto');
  });
  it('both names are valid zones for date maths', () => {
    for (const z of ['Europe/Kiev', 'Europe/Kyiv']) expect(() => new Intl.DateTimeFormat('en', { timeZone: z })).not.toThrow();
  });
});
