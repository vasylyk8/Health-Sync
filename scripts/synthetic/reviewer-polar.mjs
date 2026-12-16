// Sample Polar connection for KROK's dedicated review account only (never a real Polar account).
// Holds no tokens and has sample: true + notBefore: MAX_SAFE_INTEGER so polarSchedule never syncs it.

const SEEN = Date.UTC(2024, 0, 1, 8);

/** Firestore document for users/{uid}/integrations/polar on the reviewer account. */
export function reviewerPolar(now = Date.now()) {
  const connection = {
    provider: 'polar',
    sample: true,
    connVersion: 1,
    authVersion: 1,
    v4: {
      token: null,
      scope: ['training_sessions:read', 'sleep:read', 'nightly_recharge:read', 'activity:read', 'calendar:read', 'temperature_measurement:read', 'sports:read'],
      status: 'ok',
      errorCode: null,
      connectedAt: SEEN,
      initialDone: true,
      backfillCursor: null,
    },
    v3: {
      token: null,
      status: 'ok',
      errorCode: null,
      connectedAt: SEEN,
    },
    v3UserKey: null,
    status: 'ok',
    errorCode: null,
    connectedAt: SEEN,
    lastSyncAt: now,
    lastAttemptAt: now,
    notBefore: Number.MAX_SAFE_INTEGER,
    failures: 0,
    leaseUntil: 0,
    workouts: 2,
    days: 3,
  };
  return { connection };
}
