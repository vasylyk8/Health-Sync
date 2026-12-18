import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AccountError } from '../../src/account.js';
import {
  disconnectGarmin,
  finishGarminImport,
  garminExportOfferedTo,
  garminStatus,
  startGarminImport,
  uploadGarminExportBatch,
  type GarminConnectDeps,
} from '../../src/garmin/connect.js';
import type { GarminStore } from '../../src/garmin/store.js';
import type { GarminDoc } from '../../src/garmin/types.js';
import { duplicateOf, recordingOf } from '../../src/query/dedupe.js';
import { envelope } from '../../src/query/common.js';
import type { QueryDeps } from '../../src/query/context.js';
import { extType } from '../../src/sources/store.js';
import { emptyManifest, type BlobStore, type FileRef, type MetaStore, type TypeManifest } from '../../src/store/types.js';

class MemoryBlobs implements BlobStore {
  files = new Map<string, Buffer>();
  async write(path: string, data: Buffer) { this.files.set(path, Buffer.from(data)); }
  async read(path: string) {
    const b = this.files.get(path);
    if (!b) throw new Error(`missing blob ${path}`);
    return Buffer.from(b);
  }
  async list(prefix: string) { return [...this.files.keys()].filter((k) => k.startsWith(prefix)).sort(); }
  async delete(path: string) { this.files.delete(path); }
  async deletePrefix(prefix: string) {
    for (const k of [...this.files.keys()]) if (k.startsWith(prefix)) this.files.delete(k);
  }
  async hasAny(prefix: string) { return [...this.files.keys()].some((k) => k.startsWith(prefix)); }
}

class MemoryMeta implements MetaStore {
  deleting = false;
  generation = 1;
  connDocs = new Map<string, GarminDoc>();
  manifests = new Map<string, TypeManifest>();
  batches = new Set<string>();

  async ensureRegistered() { return { generation: this.generation }; }
  async register() {}
  async listManifests(uid: string) {
    return [...this.manifests.entries()].filter(([k]) => k.startsWith(`${uid}/`)).map(([, m]) => m);
  }
  async getManifest(uid: string, type: string) { return this.manifests.get(`${uid}/${type}`) ?? null; }
  async publish({ uid, type, batchId, generation, mutate, connection }: {
    uid: string; type: string; batchId: string; generation: number;
    mutate: (m: TypeManifest) => TypeManifest;
    connection?: { provider: string; connVersion: number };
  }): Promise<'published' | 'duplicate' | 'discarded'> {
    if (this.deleting || generation !== this.generation) return 'discarded';
    if (this.batches.has(`${uid}/${batchId}`)) return 'duplicate';
    const key = `${uid}/${type}`;
    let cur = this.manifests.get(key) ?? emptyManifest(type);
    if (connection) {
      const conn = this.connDocs.get(uid);
      if (!conn || conn.connVersion !== connection.connVersion || conn.status === 'disconnecting') return 'discarded';
      const held = cur.connVersion ?? 0;
      if (held > connection.connVersion) return 'discarded';
      if (held < connection.connVersion) cur = { ...emptyManifest(type), connVersion: connection.connVersion };
    }
    this.manifests.set(key, mutate(cur));
    this.batches.add(`${uid}/${batchId}`);
    return 'published';
  }
  async deleteManifest(uid: string, type: string) { this.manifests.delete(`${uid}/${type}`); }
  async deleteManifestUpTo(uid: string, type: string, connVersion: number) {
    const key = `${uid}/${type}`;
    const m = this.manifests.get(key);
    if (!m || (m.connVersion ?? 0) > connVersion) return false;
    this.manifests.delete(key);
    return true;
  }
  async swapFiles(_uid: string, _type: string, _p: string, _rem: string[], _add: FileRef | null) { return true; }
  async updateSummary() {}
  async listBatches() { return []; }
  async markBatchDone() {}
  async getBatch() { return null; }
  async hasBatch() { return false; }
  async setUserPatch() {}
}

class MemoryGarminStore implements GarminStore {
  constructor(private readonly meta: MemoryMeta) {}

  async getConnection(uid: string) { return this.meta.connDocs.get(uid) ?? null; }
  async startImport(uid: string, generation: number, now: number) {
    if (this.meta.deleting || generation !== this.meta.generation) return null;
    const prev = this.meta.connDocs.get(uid);
    const connVersion = (prev?.connVersion ?? 0) + 1;
    this.meta.connDocs.set(uid, {
      provider: 'garmin',
      connVersion,
      status: 'importing',
      generation,
      workouts: prev?.workouts ?? 0,
      days: prev?.days ?? 0,
      skippedFiles: prev?.skippedFiles ?? 0,
      importedWorkoutsInRun: 0,
      importedDaysInRun: 0,
      runMinDay: null,
      runMaxDay: null,
      lastSyncAt: prev?.lastSyncAt ?? null,
      earliestDay: prev?.earliestDay ?? null,
      latestDay: prev?.latestDay ?? null,
      updatedAt: now,
    });
    return { connVersion };
  }
  async recordBatchProgress(uid: string, connVersion: number, generation: number, w: number, d: number, minDay: string | null, maxDay: string | null, now: number) {
    const cur = this.meta.connDocs.get(uid);
    if (!cur || this.meta.deleting || cur.generation !== generation || cur.connVersion !== connVersion || cur.status !== 'importing') return false;
    cur.importedWorkoutsInRun += w;
    cur.importedDaysInRun += d;
    cur.runMinDay = !cur.runMinDay ? minDay : !minDay ? cur.runMinDay : cur.runMinDay <= minDay ? cur.runMinDay : minDay;
    cur.runMaxDay = !cur.runMaxDay ? maxDay : !maxDay ? cur.runMaxDay : cur.runMaxDay >= maxDay ? cur.runMaxDay : maxDay;
    cur.updatedAt = now;
    return true;
  }
  async finishImport(uid: string, connVersion: number, generation: number, skippedFiles: number, now: number) {
    const cur = this.meta.connDocs.get(uid);
    if (!cur || this.meta.deleting || cur.generation !== generation || cur.connVersion !== connVersion || cur.status !== 'importing') return null;
    const next: GarminDoc = {
      ...cur,
      status: 'ready',
      workouts: cur.importedWorkoutsInRun,
      days: cur.importedDaysInRun,
      skippedFiles,
      lastSyncAt: now,
      earliestDay: cur.runMinDay,
      latestDay: cur.runMaxDay,
      updatedAt: now,
    };
    this.meta.connDocs.set(uid, next);
    return { doc: next, workoutsWritten: cur.importedWorkoutsInRun, daysWritten: cur.importedDaysInRun };
  }
  async beginDisconnect(uid: string, now: number) {
    const cur = this.meta.connDocs.get(uid);
    if (!cur) return null;
    const purgeVersion = cur.connVersion + 1;
    cur.connVersion = purgeVersion;
    cur.status = 'disconnecting';
    cur.updatedAt = now;
    return { purgeVersion };
  }
  async finishDisconnect(uid: string, expectedVersion: number) {
    const cur = this.meta.connDocs.get(uid);
    if (cur && cur.connVersion === expectedVersion && cur.status === 'disconnecting') this.meta.connDocs.delete(uid);
  }
  async deleteConnectionDoc(uid: string) { this.meta.connDocs.delete(uid); }
}

function makeDeps(nowMs = Date.UTC(2026, 11, 16, 12, 0, 0)): { deps: GarminConnectDeps; meta: MemoryMeta; blobs: MemoryBlobs } {
  const meta = new MemoryMeta();
  const blobs = new MemoryBlobs();
  const store = new MemoryGarminStore(meta);
  return {
    meta,
    blobs,
    deps: {
      store,
      sources: { meta, data: blobs, now: () => nowMs },
      userGeneration: async () => (meta.deleting ? null : meta.generation),
    },
  };
}

describe('Garmin export-ZIP server importer', () => {
  it('offers import only when GARMIN_EXPORT_ENABLED or the hashed account label is listed', () => {
    const label = createHash('sha256').update('abc123').digest('hex').slice(0, 8);
    expect(garminExportOfferedTo('abc123', false, 'be6b008f')).toBe(false);
    expect(garminExportOfferedTo('abc123', false, label)).toBe(true);
    expect(garminExportOfferedTo('abc123', true, '')).toBe(true);
  });

  it('validates & imports chunked batches, supports re-import fencing, and purges cleanly on ungated disconnect', async () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const { deps, meta, blobs } = makeDeps(now);
    const uid = 'u1';

    // 1. Start import v1 and upload workouts + days
    const s1 = await startGarminImport(deps, uid, true);
    expect(s1.connVersion).toBe(1);

    const dayMs = Date.UTC(2026, 11, 10, 7, 0, 0);
    const u1 = await uploadGarminExportBatch(
      deps,
      uid,
      {
        connVersion: 1,
        window: { start: dayMs, end: now },
        workouts: [
          {
            providerId: '123456789',
            s: dayMs,
            e: dayMs + 3600_000,
            actName: 'Triathlon',
            sport: 'triathlon',
            dur: 3500,
            dist: 15000,
            en: 720,
            hrAvg: 149,
            hrMax: 176,
            metrics: { garmin_ascent_m: 120, garmin_training_effect_aerobic: 3.8 },
          },
        ],
        days: [
          {
            day: '2026-12-10',
            m: {
              steps: 9800,
              restingHr: 48,
              garmin_rhr_7d_avg_bpm: 50,
              hrvRmssd: 62,
              vo2max: 54,
              garmin_body_battery_high: 91,
            },
          },
        ],
      },
      true,
    );
    expect(u1).toEqual({ writtenWorkouts: 1, writtenDays: 1 });

    const f1 = await finishGarminImport(deps, uid, { connVersion: 1, skippedFiles: 2 }, true);
    expect(f1.garmin).toMatchObject({
      offered: true,
      connected: true,
      status: 'ok',
      workouts: 1,
      days: 1,
      skippedFiles: 2,
      earliestDay: '2026-12-10',
      latestDay: '2026-12-10',
    });
    expect(meta.manifests.has(`${uid}/${extType('garmin', 'workout')}`)).toBe(true);
    expect(meta.manifests.has(`${uid}/${extType('garmin', 'daily')}`)).toBe(true);
    expect((await blobs.list(`data/${uid}/ext.garmin.workout/c1/`)).length).toBeGreaterThan(0);

    // 2. Re-import v2 with ONLY days (0 workouts): stale v1 workout manifest + c1 blobs must disappear
    const s2 = await startGarminImport(deps, uid, true);
    expect(s2.connVersion).toBe(2);
    // Stale upload targeting v1 is rejected
    await expect(
      uploadGarminExportBatch(deps, uid, { connVersion: 1, days: [{ day: '2026-12-11', m: { steps: 5000 } }] }, true),
    ).rejects.toThrow(AccountError);

    await uploadGarminExportBatch(
      deps,
      uid,
      { connVersion: 2, days: [{ day: '2026-12-11', m: { steps: 11200, hrvRmssd: 65 } }] },
      true,
    );
    const f2 = await finishGarminImport(deps, uid, { connVersion: 2, skippedFiles: 0 }, true);
    expect(f2.garmin.workouts).toBe(0);
    expect(f2.garmin.days).toBe(1);
    expect(meta.manifests.has(`${uid}/${extType('garmin', 'workout')}`)).toBe(false);
    expect(meta.manifests.has(`${uid}/${extType('garmin', 'daily')}`)).toBe(true);
    expect(await blobs.list(`data/${uid}/ext.garmin.workout/c1/`)).toEqual([]);
    expect(await blobs.list(`data/${uid}/ext.garmin.daily/c1/`)).toEqual([]);
    expect((await blobs.list(`data/${uid}/ext.garmin.daily/c2/`)).length).toBeGreaterThan(0);

    // 3. Disconnect even when offered=false still purges all data
    const disc = await disconnectGarmin(deps, uid);
    expect(disc).toEqual({ disconnected: true });
    expect(await garminStatus(deps.store, uid, false)).toEqual({
      offered: false,
      connected: false,
      status: null,
      lastSyncAt: null,
      workouts: 0,
      days: 0,
      skippedFiles: 0,
    });
    expect(await blobs.list(`data/${uid}/`)).toEqual([]);
    expect(meta.manifests.size).toBe(0);
  });

  it('rejects prohibited health categories, SDNN hrv key, PII, GPS coordinates, and bad metrics', async () => {
    const { deps } = makeDeps();
    const uid = 'u1';
    await startGarminImport(deps, uid, true);
    const dayMs = Date.UTC(2026, 11, 10, 7, 0, 0);

    // Prohibited daily key: hrv (SDNN) is disallowed from Garmin (only hrvRmssd allowed)
    await expect(
      uploadGarminExportBatch(deps, uid, { connVersion: 1, days: [{ day: '2026-12-10', m: { hrv: 55 } }] }, true),
    ).rejects.toThrow(AccountError);

    // Prohibited clinical/reproductive/coordinate keys (including mixed/upper case)
    for (const badKey of [
      'ECG', 'BloodPressure', 'ecg_classification', 'systolic_bp', 'bloodGlucose', 'menstrualCyclePhase', 'startLat', 'longitude',
    ]) {
      await expect(
        uploadGarminExportBatch(deps, uid, { connVersion: 1, days: [{ day: '2026-12-10', m: { [badKey]: 10 } }] }, true),
      ).rejects.toThrow(AccountError);
    }

    // Valid Triathlon sport/activity name must still be accepted
    await expect(
      uploadGarminExportBatch(
        deps,
        uid,
        {
          connVersion: 1,
          workouts: [{ providerId: 'tri-1', s: dayMs + 5000, e: dayMs + 905_000, actName: 'Multisport', sport: 'triathlon' }],
        },
        true,
      ),
    ).resolves.toEqual({ writtenWorkouts: 1, writtenDays: 0 });

    // Prohibited GPS / email / free-text fields on workouts
    await expect(
      uploadGarminExportBatch(
        deps,
        uid,
        {
          connVersion: 1,
          workouts: [{
            providerId: 'w1',
            s: dayMs,
            e: dayMs + 1000_000,
            actName: 'Running',
            sport: 'running',
            metrics: { garmin_startLatitude: 48.1 },
          }],
        },
        true,
      ),
    ).rejects.toThrow(AccountError);
  });

  it('deduplicates Apple Watch > Garmin Connect direct > Garmin Connect Apple Health copy', () => {
    const s = Date.UTC(2026, 11, 10, 7, 0, 0);
    const e = s + 45 * 60_000;
    const appleWatch = recordingOf({
      id: 'ah-watch-1', s, e, src: 'Watch', bid: 'com.apple.health.123', dev: 'Watch7,1',
      extra: { actName: 'Running', hrAvg: 150, dist: 10000 },
    });
    const garminDirect = recordingOf({
      id: 'garmin:123', s: s + 2000, e: e + 1000, src: 'Garmin Connect', bid: null, dev: null,
      extra: { provider: 'garmin', actName: 'Running', hrAvg: 151, dist: 10050, en: 640 },
    });
    const garminAppleHealth = recordingOf({
      id: 'ah-garmin-copy', s: s + 1000, e, src: 'Garmin Connect', bid: 'com.garmin.connect.mobile', dev: 'Garmin Watch',
      extra: { actName: 'Running', hrAvg: 150, dist: 10000 },
    });

    // Case 1: Garmin direct (tier 1) vs Garmin Connect Apple Health copy (tier 2) -> direct wins
    const directVsCopy = duplicateOf([garminAppleHealth, garminDirect]);
    expect(directVsCopy.get('ah-garmin-copy')).toBe('garmin:123');
    expect(directVsCopy.has('garmin:123')).toBe(false);

    // Case 2: Apple Watch (tier 0) vs Garmin direct (tier 1) -> Apple Watch wins
    const watchVsDirect = duplicateOf([garminDirect, appleWatch]);
    expect(watchVsDirect.get('garmin:123')).toBe('ah-watch-1');
    expect(watchVsDirect.has('ah-watch-1')).toBe(false);
  });

  it('reports static Garmin export archive note instead of auto-poll reconnect advice when >24h old', () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const man = emptyManifest('ext.garmin.workout');
    man.coverage.checkedAt = now - 3 * 86_400_000;
    const wahoo = emptyManifest('ext.wahoo.workout');
    wahoo.coverage.checkedAt = now - 3 * 86_400_000;

    const deps = {
      uid: 'u1',
      meta: {} as MetaStore,
      data: {} as BlobStore,
      now: () => now,
      tz: 'UTC',
    } as QueryDeps;

    const res = envelope(deps, [['ext.garmin.workout', man], ['ext.wahoo.workout', wahoo]], true);
    expect(res.notes.some((n) => n.includes('Garmin Connect export archive') && n.includes('imports a newer export'))).toBe(true);
    expect(res.notes.some((n) => n.includes('wahoo') && n.includes('checks connected services by itself'))).toBe(true);
    expect(res.notes.find((n) => n.includes('checks connected services by itself'))).not.toContain('garmin');
  });

  it('transitions abandoned importing runs after 10 minutes to error and enforces lap allowlist & Body Battery cap', async () => {
    const startMs = Date.UTC(2026, 11, 16, 12, 0, 0);
    const { deps } = makeDeps(startMs);
    const uid = 'u1';

    await startGarminImport(deps, uid, true);
    expect((await garminStatus(deps.store, uid, true, startMs + 60_000)).status).toBe('syncing');
    expect((await garminStatus(deps.store, uid, true, startMs + 11 * 60_000)).status).toBe('error');

    // Disallowed lap key rejected
    await expect(
      uploadGarminExportBatch(
        deps,
        uid,
        {
          connVersion: 1,
          workouts: [{
            providerId: 'lap-test',
            s: startMs - 3600_000,
            e: startMs - 60_000,
            actName: 'Running',
            sport: 'running',
            laps: [{ lapIndex: 1, secretNote: 'nope' }],
          }],
        },
        true,
      ),
    ).rejects.toThrow(AccountError);

    // Body Battery chargedValue > 100 (up to 500) accepted
    await expect(
      uploadGarminExportBatch(
        deps,
        uid,
        {
          connVersion: 1,
          days: [{ day: '2026-12-16', m: { garmin_body_battery_charged: 145, garmin_body_battery_drained: 130 } }],
        },
        true,
      ),
    ).resolves.toEqual({ writtenWorkouts: 0, writtenDays: 1 });
  });
});

describe('garminExportOfferedTo', () => {
  const uid = 'some-real-uid';
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  it('offers it to everyone when enabled', () => {
    expect(garminExportOfferedTo(uid, true, '')).toBe(true);
  });
  it('matches the hashed account label, like every other switched feature', () => {
    expect(garminExportOfferedTo(uid, false, `deadbeef,${label}`)).toBe(true);
    expect(garminExportOfferedTo(uid, false, 'deadbeef')).toBe(false);
  });
  it('does not match a raw uid prefix', () => {
    expect(garminExportOfferedTo(uid, false, uid.slice(0, 8))).toBe(false);
  });
});
