import type { SourceWorkout } from '../sources/store.js';

export type SuuntoLap = NonNullable<SourceWorkout['laps']>[number];

export type SuuntoSyncStatus = 'syncing' | 'ok' | 'error' | 'reconnect';

export interface SuuntoConnection {
  provider: 'suunto';
  connVersion: number;
  providerUserId: string | null;
  tokens: string | null;
  scope: string;
  status: SuuntoSyncStatus | 'disconnecting' | 'disconnected';
  errorCode: string | null;
  connectedAt: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastFullReconcileAt: number | null;
  initialDone: boolean;
  notBefore: number;
  failures: number;
  leaseUntil: number;
  workouts: number;
  days: number;
  knownWorkoutIds: Record<string, number>;
  /** Map of workoutKey -> 1 (FIT enriched) or 0 (FIT unavailable/404), avoids re-fetching FIT every sync. */
  fitWorkoutIds?: Record<string, 0 | 1>;
  revokeAttempts?: number;
  sample?: boolean;
}

export type SuuntoAttemptStatus = 'pending' | 'used' | 'ok' | 'denied' | 'error';

export interface SuuntoAttempt {
  hash: string;
  uid: string;
  createdAt: number;
  expiresAt: number;
  status: SuuntoAttemptStatus;
  error: string | null;
}

export interface SuuntoTokenGrant {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  username?: string;
}

export interface SuuntoWorkoutHrData {
  workoutAvgHR?: number | null;
  avg?: number | null;
  workoutMaxHR?: number | null;
  hrmax?: number | null;
  max?: number | null;
}

export interface SuuntoWorkoutSummary {
  workoutKey?: string | null;
  activityId?: number | null;
  activityName?: string | null;
  startTime?: number | null;
  stopTime?: number | null;
  totalTime?: number | null;
  totalDistance?: number | null;
  energyConsumption?: number | null;
  totalAscent?: number | null;
  avgSpeed?: number | null;
  avgPower?: number | null;
  cadence?: number | null;
  tss?: number | null;
  peakEpoc?: number | null;
  feel?: number | null;
  recoveryTime?: number | null;
  timeOffsetInMinutes?: number | null;
  isIndoor?: boolean | null;
  hrdata?: SuuntoWorkoutHrData | null;
}

export interface SuuntoFitSession {
  startTimeMs?: number;
  durationSec?: number;
  elapsedSec?: number;
  distanceM?: number;
  totalCaloriesKcal?: number;
  avgHrBpm?: number;
  maxHrBpm?: number;
  avgSpeedMps?: number;
  avgPowerW?: number;
  totalAscentM?: number;
}

export interface SuuntoFitData {
  session: SuuntoFitSession | null;
  laps: SuuntoLap[];
  pauseCount: number;
}

export interface SuuntoSleepSample {
  IsNap?: boolean | null;
  isNap?: boolean | null;
  BedtimeStart?: string | number | null;
  bedtimeStart?: string | number | null;
  BedtimeEnd?: string | number | null;
  bedtimeEnd?: string | number | null;
  timestamp?: string | number | null;
  entryTime?: string | number | null;
  Duration?: number | null;
  SleepDuration?: number | null;
  sleepDuration?: number | null;
  DeepSleepDuration?: number | null;
  deepSleepDuration?: number | null;
  LightSleepDuration?: number | null;
  lightSleepDuration?: number | null;
  REMSleepDuration?: number | null;
  remSleepDuration?: number | null;
  AwakeDuration?: number | null;
  awakeDuration?: number | null;
  HRAvg?: number | null;
  hrAvg?: number | null;
  HRMin?: number | null;
  hrMin?: number | null;
  AvgHRV?: number | null;
  avgHrv?: number | null;
  MaxSpo2?: number | null;
  maxSpo2?: number | null;
  SleepQualityScore?: number | null;
  sleepQualityScore?: number | null;
  Feeling?: number | null;
  feeling?: number | null;
  entryData?: Record<string, unknown> | null;
}

export interface SuuntoRecoverySample {
  timestamp?: string | number | null;
  entryTime?: string | number | null;
  Balance?: number | null;
  balance?: number | null;
  StressState?: number | string | null;
  stressState?: number | string | null;
  entryData?: Record<string, unknown> | null;
}

export interface SuuntoDailyActivitySample {
  timestamp?: string | number | null;
  date?: string | null;
  day?: string | null;
  stepcount?: number | null;
  stepCount?: number | null;
  energyconsumption?: number | null;
  energyConsumption?: number | null;
  entryData?: Record<string, unknown> | null;
}

export interface SuuntoStatus {
  offered: boolean;
  connected: boolean;
  status: SuuntoSyncStatus | null;
  needsReconnect: boolean;
  lastSyncAt: number | null;
  workouts: number;
  days: number;
  errorCode: string | null;
}

export interface SyncGuard {
  uid: string;
  generation: number;
  connVersion: number;
}

export interface MappedWorkoutResult {
  workout: SourceWorkout;
}
