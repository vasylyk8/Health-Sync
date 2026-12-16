import type { SourceDay, SourceWorkout } from '../sources/store.js';

export type GarminImportStatus = 'importing' | 'ready' | 'error' | 'disconnecting';

export interface GarminDoc {
  provider: 'garmin';
  connVersion: number;
  status: GarminImportStatus;
  generation: number;
  workouts: number;
  days: number;
  skippedFiles: number;
  importedWorkoutsInRun: number;
  importedDaysInRun: number;
  runMinDay: string | null;
  runMaxDay: string | null;
  lastSyncAt: number | null;
  earliestDay: string | null;
  latestDay: string | null;
  updatedAt: number;
  sample?: boolean;
}

export interface GarminStatusView {
  offered: boolean;
  connected: boolean;
  status: 'ok' | 'syncing' | 'error' | null;
  lastSyncAt: number | null;
  workouts: number;
  days: number;
  skippedFiles: number;
  earliestDay?: string | null;
  latestDay?: string | null;
}

export interface GarminImportBatchRequest {
  connVersion: number;
  workouts?: SourceWorkout[];
  days?: SourceDay[];
  window?: { start: number; end: number };
}

export interface GarminImportFinishRequest {
  connVersion: number;
  skippedFiles?: number;
}
