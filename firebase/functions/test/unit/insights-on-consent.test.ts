import { describe, expect, it } from 'vitest';
import { BUILD_DELAYS_S, buildTaskId, consentThenQueue, queueProfileBuilds, type Enqueue } from '../../src/insights/on-consent.js';

const recorder = () => {
  const calls: { uid: string; id: string; delay: number }[] = [];
  const enqueue: Enqueue = async (data, opts) => { calls.push({ uid: data.uid, id: opts.id, delay: opts.scheduleDelaySeconds }); };
  return { calls, enqueue };
};
const yes = { answer: 'yes', noticeVersion: 'x' };

describe('profile build on a yes', () => {
  it('queues a build at once and one an hour later, with task IDs fixed per answer and free of the account ID', async () => {
    const r = recorder();
    expect(await consentThenQueue(yes, async () => ({ on: true }), r.enqueue, 'uid-1', 1000)).toEqual({ on: true });
    expect(r.calls.map((c) => c.delay)).toEqual([...BUILD_DELAYS_S]);
    expect(r.calls.every((c) => c.uid === 'uid-1' && !c.id.includes('uid-1'))).toBe(true);
    expect(r.calls.map((c) => c.id)).toEqual([buildTaskId('uid-1', 1000, 0), buildTaskId('uid-1', 1000, 1)]);
    expect(buildTaskId('uid-1', 1000, 0)).toBe(buildTaskId('uid-1', 1000, 0));
    expect(buildTaskId('uid-1', 1000, 0)).not.toBe(buildTaskId('uid-1', 2000, 0));
    expect(buildTaskId('uid-1', 1000, 0)).toMatch(/^[A-Za-z0-9_-]{1,500}$/);
  });

  it('passes the same time to the answer and the task IDs', async () => {
    const r = recorder();
    let saved = 0;
    await consentThenQueue(yes, async (now) => { saved = now; return { on: true }; }, r.enqueue, 'u', 4242);
    expect(saved).toBe(4242);
    expect(r.calls[0]!.id).toBe(buildTaskId('u', 4242, 0));
  });

  it('queues nothing for "not now", "off", or a yes that was not recorded as on', async () => {
    const r = recorder();
    await consentThenQueue({ answer: 'not_now' }, async () => ({ on: true }), r.enqueue, 'u');
    await consentThenQueue({ answer: 'off' }, async () => ({ on: false }), r.enqueue, 'u');
    await consentThenQueue(yes, async () => ({ on: false }), r.enqueue, 'u');
    expect(r.calls).toEqual([]);
  });

  it('a failed queue never fails or changes the answer', async () => {
    const failing: Enqueue = async () => { throw Object.assign(new Error('boom'), { code: 'functions/unavailable' }); };
    await expect(consentThenQueue(yes, async () => ({ on: true }), failing, 'u')).resolves.toEqual({ on: true });
    const sync: Enqueue = () => { throw new Error('thrown synchronously'); };
    await expect(consentThenQueue(yes, async () => ({ on: true }), sync, 'u')).resolves.toEqual({ on: true });
  });

  it('a queue that hangs does not hold the answer', async () => {
    const hanging: Enqueue = () => new Promise(() => undefined);
    const t = Date.now();
    await expect(consentThenQueue(yes, async () => ({ on: true }), hanging, 'u', 1, 50)).resolves.toEqual({ on: true });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('an answer that fails to save is reported and queues nothing', async () => {
    const r = recorder();
    await expect(consentThenQueue(yes, async () => { throw new Error('Register the device first.'); }, r.enqueue, 'u')).rejects.toThrow(/Register/);
    expect(r.calls).toEqual([]);
  });

  it('counts an already queued build (same yes sent twice) as queued', async () => {
    const dup: Enqueue = async () => { throw Object.assign(new Error('exists'), { code: 'functions/task-already-exists' }); };
    expect(await queueProfileBuilds(dup, 'u', 1)).toBe(BUILD_DELAYS_S.length);
  });
});
