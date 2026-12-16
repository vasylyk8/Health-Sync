import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '../../src/log.js';
import { DocumentReference, Firestore, Query } from 'firebase-admin/firestore';
import { addReads, collectionOf, flushReadCounts, installReadCounter, instrument } from '../../src/readcount.js';

afterEach(() => { flushReadCounts(); vi.restoreAllMocks(); });

describe('read counter', () => {
  it('names the collection of a query or a document, and nothing else', () => {
    expect(collectionOf({ _queryOptions: { collectionId: 'batches' } })).toBe('batches');
    expect(collectionOf({ parent: { id: 'accessLog' } })).toBe('accessLog');
    expect(collectionOf(null)).toBe('unknown');
  });

  it('logs one line per collection with counts only, then starts again', () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => undefined);
    addReads('batches', 3); addReads('batches', 2); addReads('users', 1); addReads('users', 0);
    flushReadCounts();
    const lines = info.mock.calls.map(([m, f]) => [m, Object.keys(f ?? {}).sort(), f?.op, f?.count]);
    expect(lines).toEqual([
      ['firestore reads', ['count', 'job', 'op'], 'batches', 5],
      ['firestore reads', ['count', 'job', 'op'], 'users', 1],
    ]);
    info.mockClear();
    flushReadCounts();
    expect(info).not.toHaveBeenCalled();
  });

  it('counts a wrapped call and returns exactly what the original returned', async () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => undefined);
    class Fake { _queryOptions = { collectionId: 'events' }; async get(x: number) { return { size: x, tag: 'same' }; } }
    instrument(Fake.prototype, 'get', (self, _a, res) => addReads(collectionOf(self), (res as { size: number }).size));
    expect(await new Fake().get(4)).toEqual({ size: 4, tag: 'same' });
    flushReadCounts();
    expect(info).toHaveBeenCalledWith('firestore reads', expect.objectContaining({ op: 'events', count: 4 }));
  });

  it('a counting error never reaches the caller', async () => {
    class Fake { async get() { return 'ok'; } }
    instrument(Fake.prototype, 'get', () => { throw new Error('boom'); });
    expect(await new Fake().get()).toBe('ok');
  });
});

describe('installed on the SDK classes', () => {
  it('counts a query once and a getAll once, and keeps results and synchronous throws', async () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => undefined);
    const q = Query.prototype as unknown as Record<string, unknown>;
    const f = Firestore.prototype as unknown as Record<string, unknown>;
    q.get = function () { return Promise.resolve({ size: 3 }); };
    f.getAll = function (...refs: unknown[]) { if (refs.length === 0) throw new Error('bad arguments'); return Promise.resolve(refs.map(() => ({}))); };
    installReadCounter();
    const query = Object.assign(Object.create(Query.prototype), { _queryOptions: { collectionId: 'accessLog' } });
    expect(await (query as Query).get()).toEqual({ size: 3 });
    const doc = Object.create(DocumentReference.prototype, { parent: { value: { id: 'users' } } });
    const docs = await (Firestore.prototype as unknown as { getAll: (...r: unknown[]) => Promise<unknown[]> }).getAll(doc);
    expect(docs).toHaveLength(1);
    expect(() => (Firestore.prototype as unknown as { getAll: () => unknown }).getAll()).toThrow('bad arguments');
    flushReadCounts();
    const seen = Object.fromEntries(info.mock.calls.map(([, fields]) => [fields?.op, fields?.count]));
    expect(seen).toEqual({ accessLog: 3, users: 1 });
  });
});
