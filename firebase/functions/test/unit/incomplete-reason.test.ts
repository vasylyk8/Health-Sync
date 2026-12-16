import { describe, expect, it } from 'vitest';
import { envelope } from '../../src/query/common.js';
import type { QueryDeps } from '../../src/query/context.js';
import type { TypeManifest } from '../../src/store/types.js';

const NOW = Date.UTC(2026, 11, 16, 12);
const man = (checkedAt: number | null) => ({ coverage: { intervals: [], statsIntervals: [], caughtUp: false, earliest: null, latest: null, checkedAt } }) as unknown as TypeManifest;
const deps = (extra: Partial<QueryDeps> = {}) => ({ now: () => NOW, ...extra }) as unknown as QueryDeps;

describe('why an answer is incomplete', () => {
  it('says "range" when the data is fresh but the requested range is not covered', () => {
    const d = deps();
    expect(envelope(d, [['_daily', man(NOW - 3_600_000)]], false).complete).toBe(false);
    expect(d.incompleteReason).toBe('range');
  });
  it('says "stale" when the data was last checked over a day ago', () => {
    const d = deps();
    envelope(d, [['_daily', man(NOW - 30 * 3_600_000)]], false);
    expect(d.incompleteReason).toBe('stale');
  });
  it('says "pending_uploads" while accepted uploads are still being processed, and keeps that over the other reasons', () => {
    const d = deps({ pendingUploadsDetected: true });
    envelope(d, [['_daily', man(NOW - 30 * 3_600_000)]], true);
    expect(d.incompleteReason).toBe('pending_uploads');
  });
  it('says "limited_history" when the read starts before the date Apple Health shares', () => {
    const d = deps({ sharedFrom: NOW - 30 * 86_400_000, readsFrom: NOW - 90 * 86_400_000 });
    envelope(d, [['_daily', man(NOW - 3_600_000)]], true);
    expect(d.incompleteReason).toBe('limited_history');
  });
  it('sets nothing for a complete answer', () => {
    const d = deps();
    envelope(d, [['_daily', man(NOW - 3_600_000)]], true);
    expect(d.incompleteReason).toBeUndefined();
  });
});
