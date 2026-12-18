import { AccountError, featureOfferedTo } from '../account.js';
import { log } from '../log.js';
import { connPrefix, extType, putRecords, purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import type { GarminStore } from './store.js';
import type { GarminDoc, GarminStatusView } from './types.js';
import { validateGarminBatch } from './validate.js';

export interface GarminConnectDeps {
  store: GarminStore;
  sources: SourceStoreDeps;
  userGeneration: (uid: string) => Promise<number | null>;
}

/**
 * Whether the Garmin export-ZIP importer is shown to this user (GARMIN_EXPORT_ENABLED, or the hashed account label in
 * GARMIN_EXPORT_TESTERS, as for every other switched feature; review and monitor accounts never count as testers).
 */
export function garminExportOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  return featureOfferedTo(uid, enabled, testers);
}

const STALE_IMPORT_MS = 10 * 60_000;

function viewOf(doc: GarminDoc | null, offered: boolean, nowMs: number = Date.now()): GarminStatusView {
  if (!doc || doc.status === 'disconnecting') {
    return { offered, connected: false, status: null, lastSyncAt: null, workouts: 0, days: 0, skippedFiles: 0 };
  }
  const staleImport = doc.status === 'importing' && nowMs - doc.updatedAt > STALE_IMPORT_MS;
  if (doc.status === 'importing' && doc.lastSyncAt === null) {
    return {
      offered,
      connected: false,
      status: staleImport ? 'error' : 'syncing',
      lastSyncAt: null,
      workouts: 0,
      days: 0,
      skippedFiles: 0,
    };
  }
  const effective = staleImport ? 'error' : doc.status;
  const mappedStatus: GarminStatusView['status'] =
    effective === 'ready' ? 'ok' : effective === 'importing' ? 'syncing' : 'error';
  return {
    offered,
    connected: doc.lastSyncAt !== null,
    status: mappedStatus,
    lastSyncAt: doc.lastSyncAt,
    workouts: doc.workouts,
    days: doc.days,
    skippedFiles: doc.skippedFiles,
    earliestDay: doc.earliestDay,
    latestDay: doc.latestDay,
  };
}

export async function garminStatus(
  store: GarminStore,
  uid: string,
  offered: boolean,
  nowMs: number = Date.now(),
): Promise<GarminStatusView> {
  return viewOf(await store.getConnection(uid), offered, nowMs);
}

export async function startGarminImport(
  deps: GarminConnectDeps,
  uid: string,
  offered: boolean,
): Promise<{ connVersion: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Garmin export import is not enabled for this account.');
  const gen = await deps.userGeneration(uid);
  if (gen === null) throw new AccountError('failed-precondition', 'Account is not active.');
  const started = await deps.store.startImport(uid, gen, deps.sources.now());
  if (!started) throw new AccountError('failed-precondition', 'Could not start Garmin import.');
  log.info('garmin import started', { uid, connVersion: started.connVersion });
  return started;
}

export async function uploadGarminExportBatch(
  deps: GarminConnectDeps,
  uid: string,
  raw: unknown,
  offered: boolean,
): Promise<{ writtenWorkouts: number; writtenDays: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Garmin export import is not enabled for this account.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AccountError('invalid-argument', 'Request payload must be an object.');
  }
  const req = raw as Record<string, unknown>;
  const connVersion = req.connVersion;
  if (typeof connVersion !== 'number' || !Number.isInteger(connVersion) || connVersion < 1) {
    throw new AccountError('invalid-argument', 'connVersion must be a positive integer.');
  }

  const conn = await deps.store.getConnection(uid);
  if (!conn || conn.status !== 'importing' || conn.connVersion !== connVersion) {
    throw new AccountError('failed-precondition', 'This import session is no longer active.');
  }

  const nowMs = deps.sources.now();
  const batch = validateGarminBatch(req.workouts, req.days, req.window, nowMs);

  const res = await putRecords(deps.sources, {
    uid,
    provider: 'garmin',
    label: 'Garmin Connect',
    connVersion,
    generation: conn.generation,
    workouts: batch.workouts,
    days: batch.days,
    window: batch.window,
  });

  if (res.workout === 'discarded' || res.daily === 'discarded') {
    throw new AccountError('failed-precondition', 'Import was superseded by a newer import or disconnect.');
  }

  const wDays = [
    ...(batch.workouts ?? []).map((w) => new Date(w.s).toISOString().slice(0, 10)),
    ...(batch.days ?? []).map((d) => d.day),
  ];
  const minDay = wDays.length ? wDays.reduce((a, b) => (a <= b ? a : b)) : null;
  const maxDay = wDays.length ? wDays.reduce((a, b) => (a >= b ? a : b)) : null;
  const addedW = batch.workouts?.length ?? 0;
  const addedD = batch.days?.length ?? 0;

  const progressed = await deps.store.recordBatchProgress(uid, connVersion, conn.generation, addedW, addedD, minDay, maxDay, nowMs);
  if (!progressed) {
    throw new AccountError('failed-precondition', 'Import was superseded while recording progress.');
  }

  return { writtenWorkouts: addedW, writtenDays: addedD };
}

export async function finishGarminImport(
  deps: GarminConnectDeps,
  uid: string,
  raw: unknown,
  offered: boolean,
): Promise<{ garmin: GarminStatusView }> {
  if (!offered) throw new AccountError('failed-precondition', 'Garmin export import is not enabled for this account.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AccountError('invalid-argument', 'Request payload must be an object.');
  }
  const req = raw as Record<string, unknown>;
  const connVersion = req.connVersion;
  if (typeof connVersion !== 'number' || !Number.isInteger(connVersion) || connVersion < 1) {
    throw new AccountError('invalid-argument', 'connVersion must be a positive integer.');
  }
  const skippedFiles = req.skippedFiles === undefined ? 0 : req.skippedFiles;
  if (typeof skippedFiles !== 'number' || !Number.isInteger(skippedFiles) || skippedFiles < 0 || skippedFiles > 1_000_000) {
    throw new AccountError('invalid-argument', 'skippedFiles is invalid.');
  }

  const gen = await deps.userGeneration(uid);
  if (gen === null) throw new AccountError('failed-precondition', 'Account is not active.');

  const finished = await deps.store.finishImport(uid, connVersion, gen, skippedFiles, deps.sources.now());
  if (!finished) throw new AccountError('failed-precondition', 'This import session cannot be completed.');

  // Replace stale manifests for any kind where this newer import supplied 0 records.
  if (connVersion > 1) {
    try {
      if (finished.workoutsWritten === 0) {
        await deps.sources.meta.deleteManifestUpTo(uid, extType('garmin', 'workout'), connVersion - 1);
      }
      if (finished.daysWritten === 0) {
        await deps.sources.meta.deleteManifestUpTo(uid, extType('garmin', 'daily'), connVersion - 1);
      }
      for (const kind of ['workout', 'daily'] as const) {
        const names = await deps.sources.data.list(`data/${uid}/${extType('garmin', kind)}/`);
        const versions = new Set(
          names
            .map((n) => /\/c(\d+)\//.exec(n.slice(`data/${uid}/${extType('garmin', kind)}`.length))?.[1])
            .filter((v): v is string => !!v)
            .map(Number),
        );
        for (const v of versions) {
          if (v < connVersion) await deps.sources.data.deletePrefix(connPrefix(uid, 'garmin', kind, v));
        }
      }
    } catch (err) {
      log.warn('garmin problem', { uid, job: 'finishGarminImport', check: 'cleanup_failed', code: (err as { code?: string }).code ?? 'internal' });
      throw err;
    }
  }

  log.info('garmin import finished', {
    uid,
    connVersion,
    workouts: finished.doc.workouts,
    days: finished.doc.days,
    skippedFiles: finished.doc.skippedFiles,
  });
  return { garmin: viewOf(finished.doc, offered) };
}

/**
 * Disconnects and purges all imported Garmin export data. Intentionally NOT gated by
 * GARMIN_EXPORT_ENABLED so users can always remove previously imported data.
 */
export async function disconnectGarmin(
  deps: { store: GarminStore; sources: Pick<SourceStoreDeps, 'meta' | 'data'>; now?: () => number },
  uid: string,
): Promise<{ disconnected: true }> {
  const nowMs = (deps.now ?? Date.now)();
  const res = await deps.store.beginDisconnect(uid, nowMs);
  let purgeVersion = res?.purgeVersion ?? 0;

  try {
    if (purgeVersion === 0) {
      // Fallback when doc was already removed or partially cleaned up: find max existing connVersion in manifests/blobs.
      for (const kind of ['workout', 'daily'] as const) {
        const type = extType('garmin', kind);
        const names = await deps.sources.data.list(`data/${uid}/${type}/`);
        for (const n of names) {
          const m = /\/c(\d+)\//.exec(n.slice(`data/${uid}/${type}`.length));
          if (m) purgeVersion = Math.max(purgeVersion, Number(m[1]));
        }
      }
      const manifests = await deps.sources.meta.listManifests(uid);
      for (const man of manifests) {
        if ((man.type === extType('garmin', 'workout') || man.type === extType('garmin', 'daily')) && man.connVersion) {
          purgeVersion = Math.max(purgeVersion, man.connVersion);
        }
      }
    }

    if (purgeVersion > 0) {
      await purgeProvider(deps.sources, uid, 'garmin', purgeVersion);
    }
    if (res) {
      await deps.store.finishDisconnect(uid, res.purgeVersion);
    }
  } catch (err) {
    log.warn('garmin problem', { uid, job: 'disconnectGarmin', check: 'purge_failed', code: (err as { code?: string }).code ?? 'internal' });
    throw err;
  }
  log.info('garmin disconnected', { uid });
  return { disconnected: true };
}

export async function garminBeforeDelete(store: GarminStore, uid: string): Promise<void> {
  await store.deleteConnectionDoc(uid);
}
