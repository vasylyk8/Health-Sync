import { createHash } from 'node:crypto';
import { log } from '../log.js';

/**
 * After a yes to "Help us build a better KROK", that person's profile is built at once instead of waiting for the
 * daily job, and once more an hour later: someone who says yes at sign-up is often still uploading their history.
 * Queueing never fails or delays the answer itself: an error is logged and the daily job builds the profile.
 */

/** Delays (seconds) of the builds queued after a yes. */
export const BUILD_DELAYS_S = [0, 3600] as const;
/** Longest time the answer waits for the queue before it is returned anyway. */
export const QUEUE_WAIT_MS = 3000;

export type Enqueue = (data: { uid: string }, opts: { id: string; scheduleDelaySeconds: number }) => Promise<unknown>;

/**
 * Task IDs are fixed per person, answer time and slot, so the same yes never queues the same build twice.
 * The account ID is hashed: task IDs show up in the Cloud Tasks console.
 */
export const buildTaskId = (uid: string, at: number, slot: number) =>
  `ins-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${at}-${slot}`;

/** Queues the builds for one yes. Never throws; returns how many builds are queued (already queued counts). */
export async function queueProfileBuilds(enqueue: Enqueue, uid: string, at: number, waitMs = QUEUE_WAIT_MS): Promise<number> {
  const one = async (delay: number, slot: number): Promise<number> => {
    try {
      await enqueue({ uid }, { id: buildTaskId(uid, at, slot), scheduleDelaySeconds: delay });
      return 1;
    } catch (err) {
      const code = (err as { code?: string }).code ?? 'internal';
      if (code === 'functions/task-already-exists') return 1;
      log.warn('insights problem', { job: 'setInsightsConsent', check: 'enqueue_failed', code });
      return 0;
    }
  };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<number>((resolve) => {
    timer = setTimeout(() => {
      log.warn('insights problem', { job: 'setInsightsConsent', check: 'enqueue_slow' });
      resolve(0);
    }, waitMs);
  });
  try {
    return await Promise.race([Promise.all(BUILD_DELAYS_S.map(one)).then((r) => r.reduce((a, b) => a + b, 0)), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Records the answer, then queues the builds when it was a yes. The answer's result is returned unchanged whatever
 * happens to the queueing; only an error in recording the answer itself reaches the app.
 */
export async function consentThenQueue<R extends { on: boolean }>(
  answer: unknown, save: (now: number) => Promise<R>, enqueue: Enqueue, uid: string, now: number = Date.now(), waitMs = QUEUE_WAIT_MS,
): Promise<R> {
  const result = await save(now);
  if (result.on && (answer as { answer?: unknown } | null)?.answer === 'yes') await queueProfileBuilds(enqueue, uid, now, waitMs);
  return result;
}
