import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '../../src/log.js';

const before = process.env.HS_LOG;
afterEach(() => { vi.restoreAllMocks(); if (before === undefined) delete process.env.HS_LOG; else process.env.HS_LOG = before; });

describe('log fields that reach Cloud Logging', () => {
  it('keeps the merge tallies and the read counts, and still drops anything not listed', () => {
    process.env.HS_LOG = 'on';
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    log.info('compacted', { uid: 'u', type: 't', count: 2, rowsIn: 8, rowsOut: 5, bytesIn: 100, bytesOut: 60, secretValue: 'x' } as never);
    log.info('firestore reads', { job: 'mcp', op: 'accessLog', count: 7 });
    const lines = write.mock.calls.map(([l]) => JSON.parse(String(l)));
    expect(lines[0]).toMatchObject({ message: 'compacted', rowsIn: 8, rowsOut: 5, bytesIn: 100, bytesOut: 60 });
    expect(lines[0]).not.toHaveProperty('secretValue');
    expect(lines[1]).toMatchObject({ message: 'firestore reads', job: 'mcp', op: 'accessLog', count: 7 });
  });
});
