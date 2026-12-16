/**
 * Counts Firestore document reads per collection and logs them, so we can see which job or call drives the bill
 * (Google reports only the total). Counts and collection names only: no document ids, values or user ids.
 *
 * Each function is its own Cloud Run service, so `K_SERVICE` names who read. Counts are logged every few seconds while
 * reads happen and at the end of every scheduled job. A request that ends and then goes idle may leave its last
 * few seconds unlogged until the instance next wakes, so the totals are a close lower bound, not an invoice.
 * Not counted: aggregation queries (count()), which Google bills per 1,000 index entries, and query streams,
 * live listeners and recursiveDelete (used by account purges).
 */
import { DocumentReference, Firestore, Query, Transaction } from 'firebase-admin/firestore';
import { log } from './log.js';

const FLUSH_MS = 10_000;
const counts = new Map<string, number>();
let timer: NodeJS.Timeout | undefined;
let installed = false;

const service = () => process.env.K_SERVICE ?? process.env.FUNCTION_TARGET ?? 'local';

/** The collection a query or document belongs to (its last path segment: "batches", "accessLog", ...). */
export function collectionOf(ref: unknown): string {
  try {
    const r = ref as { parent?: { id?: string }; _queryOptions?: { collectionId?: string } };
    return r._queryOptions?.collectionId ?? r.parent?.id ?? 'unknown';
  } catch { return 'unknown'; }
}

export function addReads(collection: string, n: number): void {
  if (n <= 0) return;
  counts.set(collection, (counts.get(collection) ?? 0) + n);
  timer ??= setTimeout(flushReadCounts, FLUSH_MS).unref();
}

export function flushReadCounts(): void {
  if (timer) { clearTimeout(timer); timer = undefined; }
  if (counts.size === 0) return;
  const job = service();
  for (const [op, count] of counts) log.info('firestore reads', { job, op, count });
  counts.clear();
}

type Fn = (...args: unknown[]) => unknown;
/** Wraps `proto[method]` so each result is counted; a counting error never changes what the caller gets. */
export function instrument(proto: object, method: string, count: (self: unknown, args: unknown[], result: unknown) => void): void {
  const original = (proto as Record<string, Fn>)[method]!;
  // Not async: the original may throw synchronously (bad arguments), and that must stay a synchronous throw.
  (proto as Record<string, Fn>)[method] = function (this: unknown, ...args: unknown[]) {
    const pending = original.apply(this, args) as Promise<unknown>;
    return pending.then((result) => {
      try { count(this, args, result); } catch { /* counting only */ }
      return result;
    });
  };
}

const sizeOf = (r: unknown) => (r as { size?: number }).size;
const isDoc = (r: unknown) => r instanceof DocumentReference;

export function installReadCounter(): void {
  if (installed) return;
  installed = true;
  // A query read costs one read per document returned (at least one).
  instrument(Query.prototype, 'get', (self, _a, res) => addReads(collectionOf(self), Math.max(1, sizeOf(res) ?? 1)));
  // DocumentReference.get() calls Firestore.getAll() inside the SDK, so counting getAll covers single-document reads too.
  const countDocs = (refs: unknown[], res: unknown) => {
    const docs = Array.isArray(res) ? res : [];
    const only = refs.filter(isDoc);
    docs.forEach((_d, i) => addReads(collectionOf(only[i] ?? only[0]), 1));
  };
  instrument(Firestore.prototype, 'getAll', (_s, args, res) => countDocs(args, res));
  instrument(Transaction.prototype, 'getAll', (_s, args, res) => countDocs(args, res));
  instrument(Transaction.prototype, 'get', (_s, args, res) => {
    const target = args[0];
    addReads(collectionOf(target), isDoc(target) ? 1 : Math.max(1, sizeOf(res) ?? 1));
  });
}
