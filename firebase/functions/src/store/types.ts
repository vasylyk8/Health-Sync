/** Storage and metadata abstractions, so ingestion and tools are testable without the cloud. */

export interface BlobStore {
  read(path: string): Promise<Buffer>;
  write(path: string, data: Buffer): Promise<void>;
  /** Downloads to a local file path (streams for large objects). */
  download(path: string, localPath: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
  /** Object names starting with `prefix`. */
  list(prefix: string): Promise<string[]>;
  /** Bounded existence check, avoiding an unbounded listing on the query path. */
  hasAny?(prefix: string): Promise<boolean>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

export type Interval = [number, number];

export interface Coverage {
  /** Time ranges (UTC ms) known to be fully synced for this type. */
  intervals: Interval[];
  /** Time ranges covered by merged hourly statistics (usually all history, early). */
  statsIntervals: Interval[];
  /** True once the anchored full-history pass reached the end. */
  caughtUp: boolean;
  earliest: number | null;
  latest: number | null;
  /** Last time the phone successfully read this type (even if nothing new). */
  checkedAt: number | null;
  /** When the most recent data became queryable. */
  visibleAt: number | null;
}

export interface FileRef {
  path: string;
  bytes: number;
  /**
   * Raw stream files only: columns stored as integers X with the real value X / scale[col] (delta-encoded
   * integers are several times smaller than doubles). A column not listed here is a plain DOUBLE column.
   */
  scale?: Record<string, number>;
}

export interface TypeManifest {
  type: string;
  version: number;
  /** Partition key ("2024-03", "_profile", "_tombstones") -> files. */
  files: Record<string, FileRef[]>;
  coverage: Coverage;
  records: number;
  /** Active reconcile pass, if any, and the upload sequence number it started at. */
  reconcileId?: string | null;
  reconcileStartSeq?: number | null;
  /** Set when some partition has accumulated enough files to be worth compacting. */
  fragmented?: boolean;
  /**
   * Another source's area only (`ext.<provider>.<kind>`, docs/DATA_CONTRACT.md "Other sources"): the connection
   * (`users/{uid}/integrations/{provider}.connVersion`) these files belong to. A newer connection's first publish replaces it.
   */
  connVersion?: number;
}

/** A runner's self-set expected finish time for one race (users/{uid}.raceGoals[raceId]). Not a measurement. */
export interface RaceGoal {
  raceName: string;
  /** Local calendar date, YYYY-MM-DD. */
  raceDate: string;
  goalSeconds: number;
  updatedAt: number;
}

export const MAX_RACE_GOALS = 10;

export interface UserDoc {
  /** Consent categories the user switched on (see CATEGORIES in config.ts); missing = the defaults. */
  categories?: string[];
  generation: number;
  deleting: boolean;
  createdAt: number;
  lastVisibleAt: number | null;
  tz: string | null;
  connections: Partial<Record<string, { setUpAt: number; lastUsedAt: number }>>;
  links: Partial<Record<string, { tokenHash: string; createdAt: number }>>;
  /** Optional expected finish times keyed by race id; at most MAX_RACE_GOALS. Deleted with the user doc. */
  raceGoals?: Record<string, RaceGoal>;
  /**
   * How much history Apple Health shares with KROK, as the phone last reported it (header `sharedFrom`): `from` = the
   * earliest date it may read (iOS 27 "Past 30 Days"), null = all recorded data. `at` = when the phone checked. Missing:
   * never reported (older app or iOS), which means all recorded data.
   */
  healthAccess?: { from: number | null; at: number };
  /**
   * "Help us build a better KROK" consent. `label` is a random pseudonymous id (never the uid) used by the owner's
   * analytics tools; the profile itself lives in users/{uid}/insights/profile and is deleted when this is turned off.
   */
  insights?: { on: boolean; at: number; noticeVersion?: string; label?: string; declines?: number; declinedAt?: number; withdrawnAt?: number; noticeSeen?: string };
  /** Notification settings from the app. `token` is the FCM token; news needs its own opt-in (newsOptInAt). Deleted with the user doc. */
  push?: { token?: string; sync: boolean; workout: boolean; news: boolean; updatedAt: number; newsOptInAt?: number; lastSyncAlertAt?: number; lastNewsAt?: number };
  /** The one-question card for top users (feedback/feedback.ts): answered, or "Not now" (how often, and when last). */
  topUserAsk?: { answeredAt?: number; laterAt?: number; laters?: number };
  oauthEpochs?: Partial<Record<string, number>>;
  oauthProfileId?: string;
  /** Product milestones only. Never contains Health values, free text, or external identity data. */
  analytics?: {
    firstOpenedAt?: number;
    /** Latest app open (any launch or return to the app); firstOpenedAt stays the first. */
    lastOpenedAt?: number;
    healthConnectStartedAt?: number;
    healthConnectedAt?: number;
    appleLinkedAt?: number;
    firstSyncReadyAt?: number;
    assistantConnectedAt?: number;
    activatedAt?: number;
    activationProvider?: string;
    appVersion?: string;
    /** Build the account was first seen on: App Store, TestFlight (also App Review) or a development build. */
    channel?: 'appstore' | 'testflight' | 'debug';
    /** This install switched to an account the Apple ID already owned; it is an install, never a separate person. */
    restoredAt?: number;
    /** The operator's own or a test account: left out of every product number. Set by the analytics-internal task. */
    internal?: boolean;
    /** The account's contribution was added to the identifier-free analytics adjustments when its deletion began. */
    archivedAt?: number;
    /** Latest coarse device facts from device_reported (region bucket, iOS major version), overwritten each time. */
    device?: { region?: string; osMajor?: number; updatedAt: number };
  };
}

export type BatchState = 'published' | 'rejected' | 'discarded';

/** Per-batch record check (users/{uid}/batches/{batchId}): no values, only the data type name and counts. */
export interface BatchCounts {
  type: string;
  mode: string;
  /** Records in the file the phone sent. */
  sent: number;
  /** Records the server stored. */
  kept: number;
  /** Records skipped as invalid (sent - kept). */
  skipped: number;
}

/** One raw data stream (heart rate, route, ...) of a workout, as stored in Parquet. */
export interface StreamInfo {
  /** Generation of the phone-side read that wrote these files; a newer one replaces older files. */
  gen: number;
  files: FileRef[];
  points: number;
  unit: string | null;
  /** Value columns present (v, lat, lon, alt, spd, crs, ha, va). */
  cols: string[];
}

/** Index of the raw data uploaded for one workout (Firestore: users/{uid}/workouts/{wid}). */
export interface WorkoutDataDoc {
  wid: string;
  version: number;
  streams: Record<string, StreamInfo>;
  /** What the phone said it would send (stream -> point count) for generation `expectedGen`. */
  expected: Record<string, number> | null;
  expectedGen: number | null;
  /** True once every expected stream of `expectedGen` has arrived in full. */
  rawComplete: boolean;
  updatedAt: number;
  /** Earliest raw-data timestamp (UTC ms), to find the workout's summary partition without scanning all. */
  firstT?: number | null;
}

export function emptyWorkoutData(wid: string): WorkoutDataDoc {
  return { wid, version: 0, streams: {}, expected: null, expectedGen: null, rawComplete: false, updatedAt: 0, firstT: null };
}

export interface MetaStore {
  getUser(uid: string): Promise<UserDoc | null>;
  getManifest(uid: string, type: string): Promise<TypeManifest | null>;
  listManifests(uid: string): Promise<TypeManifest[]>;
  /** Final state of a batch, or null if it has not been finished yet. */
  batchState(uid: string, batchId: string): Promise<BatchState | null>;
  markBatch(uid: string, batchId: string, state: BatchState, detail?: string): Promise<void>;
  /** Adds the record check to a processed batch's state: records the phone sent vs records stored (counts only). */
  noteBatchCounts(uid: string, batchId: string, counts: BatchCounts): Promise<void>;
  /**
   * In one transaction: if the user still exists with `generation`, is not being deleted and the
   * batch is not already published, applies `mutate` to the type manifest, marks the batch
   * published and applies `userPatch`. Otherwise records why and changes nothing.
   */
  publish(args: {
    uid: string;
    type: string;
    batchId: string;
    generation: number;
    mutate: (m: TypeManifest) => TypeManifest;
    userPatch?: UserPatch;
    /**
     * Another source's area only: also requires `users/{uid}/integrations/{provider}.connVersion` to equal `connVersion`.
     * A manifest of an older connection is replaced by an empty one before `mutate`; one of a newer connection discards.
     */
    connection?: { provider: string; connVersion: number };
  }): Promise<'published' | 'duplicate' | 'discarded'>;
  /**
   * Another source's area only: deletes the manifest if it belongs to connection `connVersion` or an older one (one
   * transaction), so a reconnect that published meanwhile keeps its data. Returns whether it was deleted.
   */
  deleteManifestUpTo(uid: string, type: string, connVersion: number): Promise<boolean>;
  /**
   * Compaction: atomically removes `removed` paths from a partition and adds `added`, keeping any
   * files published meanwhile. Returns false (no change) if some removed path is already gone.
   */
  swapFiles(uid: string, type: string, partition: string, removed: string[], added: FileRef | null): Promise<boolean>;
  getWorkoutData(uid: string, wid: string): Promise<WorkoutDataDoc | null>;
  listWorkoutData(uid: string): Promise<WorkoutDataDoc[]>;
  /** Like `publish`, but for one workout's raw-data index. `batchId` must be unique per workout. */
  publishWorkoutData(args: {
    uid: string;
    wid: string;
    batchId: string;
    generation: number;
    mutate: (d: WorkoutDataDoc) => WorkoutDataDoc;
    userPatch?: UserPatch;
  }): Promise<'published' | 'duplicate' | 'discarded'>;
  /** Removes one type's manifest (used when a data type is no longer synced). */
  deleteManifest(uid: string, type: string): Promise<void>;
  /** Removes the raw-data index of deleted workouts and returns the files it referenced. */
  deleteWorkoutData(uid: string, wids: string[]): Promise<FileRef[]>;
}

export function emptyManifest(type: string): TypeManifest {
  return {
    type,
    version: 0,
    files: {},
    coverage: { intervals: [], statsIntervals: [], caughtUp: false, earliest: null, latest: null, checkedAt: null, visibleAt: null },
    records: 0,
    reconcileId: null,
    reconcileStartSeq: null,
    fragmented: false,
  };
}

/** Merge a new interval into a sorted, non-overlapping list (touching intervals are joined). */
/** "Last updated" is written at most once a minute: every publish touches the user doc, and
 *  parallel uploads would otherwise contend on it (Firestore sustains ~1 write/s per doc). */
export const LAST_VISIBLE_MIN_STEP_MS = 60_000;

export type UserPatch = Partial<Pick<UserDoc, 'lastVisibleAt' | 'tz' | 'healthAccess'>>;

export function effectiveUserPatch(user: UserDoc, patch: UserPatch | undefined) {
  const out: UserPatch = {};
  if (!patch) return out;
  if (patch.tz !== undefined && patch.tz !== user.tz) out.tz = patch.tz;
  // Only a newer check changes it (a batch queued before the person changed the setting must not undo the change),
  // and only when it differs (no write per batch).
  const access = patch.healthAccess;
  if (access && access.at > (user.healthAccess?.at ?? 0) && access.from !== (user.healthAccess?.from ?? null)) out.healthAccess = access;
  if (patch.lastVisibleAt != null && (user.lastVisibleAt == null || patch.lastVisibleAt - user.lastVisibleAt >= LAST_VISIBLE_MIN_STEP_MS)) {
    out.lastVisibleAt = patch.lastVisibleAt;
  }
  return out;
}

export function addInterval(list: Interval[], iv: Interval): Interval[] {
  const all = [...list, iv].sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const cur of all) {
    const last = out[out.length - 1];
    if (last && cur[0] <= last[1]) last[1] = Math.max(last[1], cur[1]);
    else out.push([cur[0], cur[1]]);
  }
  return out;
}

/** True if [start, end] lies entirely inside the union of intervals. */
export function covers(list: Interval[], start: number, end: number): boolean {
  return list.some(([a, b]) => a <= start && end <= b);
}
