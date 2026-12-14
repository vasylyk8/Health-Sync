import type { Firestore } from 'firebase-admin/firestore';
import { resolveRestoredInstall } from './archive.js';
import { CHANNELS, ENUM_EVENTS, ENUM_FIELDS, SYNC_TRIGGERS, MILESTONE_FIELD, PRODUCT_EVENTS, regionBucket, SERVER_ONLY_EVENTS, STRAVA_CATEGORIES, STRAVA_DECISIONS, STRAVA_LATENCY, STRAVA_MODES, STRAVA_PRE_SUBMIT_REASONS, STRAVA_STREAM_EVENTS, STRAVA_TYPE_BUCKETS, type Channel, type RegionBucket, type ProductEvent, type ProductEventName, type SyncOutcome, SYNC_ERROR_KINDS, type SyncErrorKind } from './contract.js';
import type { UserDoc } from '../store/types.js';

const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/;
const OUTCOMES = new Set<SyncOutcome>(['success', 'error', 'offline']);
const EVENT_TTL_MS = 90 * 86_400_000;

export class AnalyticsEventError extends Error {
  constructor(readonly code: 'invalid-argument' | 'failed-precondition', message: string) { super(message); }
}

export interface ParsedProductEvent {
  name: ProductEventName;
  appVersion?: string;
  channel?: Channel;
  outcome?: SyncOutcome;
  errorKind?: SyncErrorKind;
  durationMs?: number;
  uploadedBatches?: number;
  pendingBatches?: number;
  /** Phone-generated id: a queued event that is sent twice is recorded once. */
  eventId?: string;
  /** How long the event waited on the phone (offline, app closed) before this send. Relative, so the phone's clock setting does not matter. */
  queuedMs?: number;
  /** device_reported only: the region bucket of the phone's locale country (the country code itself is not kept). */
  region?: RegionBucket;
  /** device_reported only: iOS major version. */
  osMajor?: number;
  screen?: string;
  answer?: string;
  type?: string;
  reason?: string;
  action?: string;
  length?: string;
  trigger?: string;
  stravaMode?: string;
  typesBucket?: string;
  skipAppleNative?: boolean;
  decision?: string;
  category?: string;
  latency?: string;
}

const STRAVA_FIELDS = ['stravaMode', 'typesBucket', 'skipAppleNative', 'decision', 'category', 'latency'] as const;

function oneOf(raw: Record<string, unknown>, key: string, values: readonly string[], name: string): string {
  const v = raw[key];
  if (typeof v !== 'string' || !values.includes(v)) throw new AnalyticsEventError('invalid-argument', `${name} requires ${key}: one of ${values.join(', ')}.`);
  return v;
}

/** Strava push events with more than one enum property (docs/STRAVA.md). Nothing Strava returned is accepted here. */
function parseStravaStream(name: ProductEventName, raw: Record<string, unknown>): Partial<ParsedProductEvent> {
  const allowed: Record<string, readonly string[]> = {
    strava_connect_started: [],
    strava_settings_changed: ['stravaMode', 'typesBucket', 'skipAppleNative'],
    strava_push_decision: ['decision', 'category'],
    strava_handed_over: ['latency'],
    strava_pre_submit_failed: ['reason'],
  };
  const keys = allowed[name] ?? [];
  for (const k of [...STRAVA_FIELDS, 'reason']) {
    if (raw[k] !== undefined && !keys.includes(k)) throw new AnalyticsEventError('invalid-argument', `${name} does not accept ${k}.`);
  }
  switch (name) {
    case 'strava_settings_changed': {
      // skipAppleNative: sent by app 1.2.3 only; checked, then dropped (the setting no longer exists).
      if (raw.skipAppleNative !== undefined && typeof raw.skipAppleNative !== 'boolean') throw new AnalyticsEventError('invalid-argument', `${name} takes skipAppleNative as true or false.`);
      return { stravaMode: oneOf(raw, 'stravaMode', STRAVA_MODES, name), typesBucket: oneOf(raw, 'typesBucket', STRAVA_TYPE_BUCKETS, name) };
    }
    case 'strava_push_decision':
      return { decision: oneOf(raw, 'decision', STRAVA_DECISIONS, name), ...(raw.category !== undefined ? { category: oneOf(raw, 'category', STRAVA_CATEGORIES, name) } : {}) };
    case 'strava_handed_over':
      return { latency: oneOf(raw, 'latency', STRAVA_LATENCY, name) };
    case 'strava_pre_submit_failed':
      return { reason: oneOf(raw, 'reason', STRAVA_PRE_SUBMIT_REASONS, name) };
    default:
      return {};
  }
}

const EVENT_ID_RE = /^[0-9A-Fa-f-]{36}$/;
/** Older queued events are dropped by the phone; the server refuses to backdate further. */
export const MAX_QUEUED_MS = 7 * 86_400_000;
const MAX_BATCH_COUNT = 1_000_000;
const COUNTRY_RE = /^[A-Z]{2}$/;

function intField(raw: Record<string, unknown>, key: string, max: number): number | undefined {
  const v = raw[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) throw new AnalyticsEventError('invalid-argument', `${key} must be an integer from 0 to ${max}.`);
  return v;
}

/** Strict allowlist: unknown keys are rejected so sensitive fields cannot sneak in later. */
export function parseProductEvent(value: unknown, opts: { server?: boolean } = {}): ParsedProductEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AnalyticsEventError('invalid-argument', 'event must be an object.');
  const raw = value as Record<string, unknown>;
  const allowed = new Set(['name', 'appVersion', 'channel', 'outcome', 'errorKind', 'durationMs', 'uploadedBatches', 'pendingBatches', 'eventId', 'queuedMs', 'region', 'osMajor', ...ENUM_FIELDS, 'trigger', ...STRAVA_FIELDS]);
  const unknown = Object.keys(raw).filter((k) => !allowed.has(k));
  if (unknown.length) throw new AnalyticsEventError('invalid-argument', `unsupported analytics field: ${unknown[0]}`);
  if (typeof raw.name !== 'string' || !(PRODUCT_EVENTS as readonly string[]).includes(raw.name)) {
    throw new AnalyticsEventError('invalid-argument', `name must be one of: ${PRODUCT_EVENTS.join(', ')}`);
  }
  const name = raw.name as ProductEventName;
  if (SERVER_ONLY_EVENTS.has(name) && !opts.server) throw new AnalyticsEventError('invalid-argument', `${name} is recorded by the server only.`);
  if (!STRAVA_STREAM_EVENTS.has(name)) {
    for (const k of STRAVA_FIELDS) if (raw[k] !== undefined) throw new AnalyticsEventError('invalid-argument', `${name} does not accept ${k}.`);
  }
  if (name !== 'sync_finished' && raw.trigger !== undefined) throw new AnalyticsEventError('invalid-argument', `${name} does not accept trigger.`);
  const appVersion = raw.appVersion === undefined ? undefined : raw.appVersion;
  if (appVersion !== undefined && (typeof appVersion !== 'string' || !VERSION_RE.test(appVersion))) {
    throw new AnalyticsEventError('invalid-argument', 'appVersion is invalid.');
  }
  if (raw.channel !== undefined && (typeof raw.channel !== 'string' || !(CHANNELS as readonly string[]).includes(raw.channel))) {
    throw new AnalyticsEventError('invalid-argument', `channel must be one of: ${CHANNELS.join(', ')}`);
  }
  if (raw.eventId !== undefined && (typeof raw.eventId !== 'string' || !EVENT_ID_RE.test(raw.eventId))) {
    throw new AnalyticsEventError('invalid-argument', 'eventId must be a UUID.');
  }
  const queuedMs = intField(raw, 'queuedMs', MAX_QUEUED_MS);
  const common = {
    name,
    ...(appVersion !== undefined ? { appVersion: appVersion as string } : {}),
    ...(raw.channel !== undefined ? { channel: raw.channel as Channel } : {}),
    ...(raw.eventId !== undefined ? { eventId: (raw.eventId as string).toLowerCase() } : {}),
    ...(queuedMs !== undefined ? { queuedMs } : {}),
  };
  if (STRAVA_STREAM_EVENTS.has(name)) {
    if (raw.outcome !== undefined || raw.durationMs !== undefined || raw.uploadedBatches !== undefined || raw.pendingBatches !== undefined || raw.region !== undefined || raw.osMajor !== undefined
      || raw.screen !== undefined || raw.answer !== undefined || raw.type !== undefined || raw.action !== undefined || raw.length !== undefined) {
      throw new AnalyticsEventError('invalid-argument', `${name} accepts only its Strava properties.`);
    }
    return { ...common, ...parseStravaStream(name, raw) };
  }
  const spec = ENUM_EVENTS[name];
  for (const f of ENUM_FIELDS) {
    if (raw[f] !== undefined && spec?.field !== f) throw new AnalyticsEventError('invalid-argument', `${name} does not accept ${f}.`);
  }
  if (spec) {
    const v = raw[spec.field];
    if (typeof v !== 'string' || !spec.values.includes(v)) throw new AnalyticsEventError('invalid-argument', `${name} requires ${spec.field}: one of ${spec.values.join(', ')}.`);
    if (raw.outcome !== undefined || raw.durationMs !== undefined || raw.uploadedBatches !== undefined || raw.pendingBatches !== undefined || raw.region !== undefined || raw.osMajor !== undefined) {
      throw new AnalyticsEventError('invalid-argument', `${name} accepts only ${spec.field}.`);
    }
    return { ...common, [spec.field]: v };
  }
  if (name !== 'sync_finished' && raw.errorKind !== undefined) throw new AnalyticsEventError('invalid-argument', `${name} does not accept errorKind.`);
  if (name !== 'device_reported' && (raw.region !== undefined || raw.osMajor !== undefined)) throw new AnalyticsEventError('invalid-argument', `${name} does not accept device properties.`);
  if (name === 'sync_finished') {
    if (typeof raw.outcome !== 'string' || !OUTCOMES.has(raw.outcome as SyncOutcome)) {
      throw new AnalyticsEventError('invalid-argument', 'sync_finished requires a valid outcome.');
    }
    if (typeof raw.durationMs !== 'number' || !Number.isInteger(raw.durationMs) || raw.durationMs < 0 || raw.durationMs > 3_600_000) {
      throw new AnalyticsEventError('invalid-argument', 'sync_finished requires durationMs from 0 to 3600000.');
    }
    const uploadedBatches = intField(raw, 'uploadedBatches', MAX_BATCH_COUNT);
    const pendingBatches = intField(raw, 'pendingBatches', MAX_BATCH_COUNT);
    if (raw.errorKind !== undefined && (raw.outcome !== 'error' || typeof raw.errorKind !== 'string' || !(SYNC_ERROR_KINDS as readonly string[]).includes(raw.errorKind))) {
      throw new AnalyticsEventError('invalid-argument', `errorKind goes with outcome error only and is one of: ${SYNC_ERROR_KINDS.join(', ')}.`);
    }
    if (raw.trigger !== undefined && (typeof raw.trigger !== 'string' || !(SYNC_TRIGGERS as readonly string[]).includes(raw.trigger))) {
      throw new AnalyticsEventError('invalid-argument', `trigger must be one of: ${SYNC_TRIGGERS.join(', ')}.`);
    }
    return { ...common, outcome: raw.outcome as SyncOutcome, durationMs: raw.durationMs, ...(raw.errorKind !== undefined ? { errorKind: raw.errorKind as SyncErrorKind } : {}),
      ...(raw.trigger !== undefined ? { trigger: raw.trigger as string } : {}),
      ...(uploadedBatches !== undefined ? { uploadedBatches } : {}), ...(pendingBatches !== undefined ? { pendingBatches } : {}) };
  }
  if (name === 'device_reported') {
    if (raw.outcome !== undefined || raw.durationMs !== undefined || raw.uploadedBatches !== undefined || raw.pendingBatches !== undefined) {
      throw new AnalyticsEventError('invalid-argument', 'device_reported does not accept sync properties.');
    }
    if (typeof raw.region !== 'string' || !COUNTRY_RE.test(raw.region)) throw new AnalyticsEventError('invalid-argument', 'device_reported requires region as a two-letter country code.');
    const osMajor = intField(raw, 'osMajor', 99);
    if (osMajor === undefined || osMajor < 13) throw new AnalyticsEventError('invalid-argument', 'device_reported requires osMajor from 13 to 99.');
    return { ...common, region: regionBucket(raw.region), osMajor };
  }
  if (raw.outcome !== undefined || raw.durationMs !== undefined || raw.uploadedBatches !== undefined || raw.pendingBatches !== undefined) {
    throw new AnalyticsEventError('invalid-argument', `${name} does not accept sync properties.`);
  }
  return common;
}

/** What the server itself knows about the caller (from the verified ID token), never sent by the app. */
export interface CallerFacts {
  /** The ID token was issued for Sign in with Apple. */
  apple?: boolean;
}

function emptyUser(now: number): UserDoc {
  return { generation: 1, deleting: false, createdAt: now, lastVisibleAt: null, tz: null, connections: {}, links: {} };
}

/** Records an app event and atomically sets its one-time milestone. */
export async function recordProductEvent(db: Firestore, uid: string, input: unknown, now = Date.now(), caller: CallerFacts = {}, opts: { server?: boolean } = {}): Promise<{ recorded: boolean }> {
  // Sent by the account a reinstall switched to, naming its throwaway install account; never stored as an event.
  if (input && typeof input === 'object' && (input as { name?: unknown }).name === 'restore_completed') {
    const raw = input as Record<string, unknown>;
    const extra = Object.keys(raw).filter((k) => !['name', 'previousInstall', 'channel', 'appVersion'].includes(k));
    if (extra.length) throw new AnalyticsEventError('invalid-argument', `unsupported analytics field: ${extra[0]}`);
    return resolveRestoredInstall(db, uid, raw.previousInstall, now);
  }
  const parsed = parseProductEvent(input, opts);
  const at = now - (parsed.queuedMs ?? 0);
  const userRef = db.collection('users').doc(uid);
  // A phone-generated id makes a resent queued event idempotent; without one every send is a new event.
  const eventRef = parsed.eventId ? db.collection('productEvents').doc(`${uid}_${parsed.eventId}`) : db.collection('productEvents').doc();
  return db.runTransaction(async (tx) => {
    const [snap, existing] = await Promise.all([tx.get(userRef), parsed.eventId ? tx.get(eventRef) : Promise.resolve(null)]);
    if (existing?.exists) return { recorded: false };
    const user = snap.exists ? (snap.data() as UserDoc) : emptyUser(now);
    if (user.deleting) throw new AnalyticsEventError('failed-precondition', 'This account is being deleted.');
    const milestone = MILESTONE_FIELD[parsed.name];
    const analytics = (user.analytics ?? {}) as Record<string, unknown>;
    const already = milestone ? analytics[milestone] !== undefined : false;
    const event: ProductEvent = { uid, name: parsed.name, at, expireAt: new Date(at + EVENT_TTL_MS),
      ...(parsed.appVersion ? { appVersion: parsed.appVersion } : {}),
      ...(parsed.channel ? { channel: parsed.channel } : {}),
      ...(parsed.outcome ? { outcome: parsed.outcome } : {}), ...(parsed.errorKind ? { errorKind: parsed.errorKind } : {}),
      ...(parsed.durationMs !== undefined ? { durationMs: parsed.durationMs } : {}),
      ...(parsed.uploadedBatches !== undefined ? { uploadedBatches: parsed.uploadedBatches } : {}),
      ...(parsed.pendingBatches !== undefined ? { pendingBatches: parsed.pendingBatches } : {}),
      ...(parsed.screen ? { screen: parsed.screen } : {}), ...(parsed.answer ? { answer: parsed.answer } : {}),
      ...(parsed.type ? { type: parsed.type } : {}), ...(parsed.reason ? { reason: parsed.reason } : {}),
      ...(parsed.action ? { action: parsed.action } : {}), ...(parsed.length ? { length: parsed.length } : {}), ...(parsed.trigger ? { trigger: parsed.trigger } : {}),
      ...(parsed.stravaMode ? { stravaMode: parsed.stravaMode } : {}), ...(parsed.typesBucket ? { typesBucket: parsed.typesBucket } : {}),
      ...(parsed.skipAppleNative !== undefined ? { skipAppleNative: parsed.skipAppleNative } : {}),
      ...(parsed.decision ? { decision: parsed.decision } : {}), ...(parsed.latency ? { latency: parsed.latency } : {}),
      // Sport group only for people who said yes to "Help us build a better KROK"; dropped otherwise.
      ...(parsed.category && user.insights?.on === true ? { category: parsed.category } : {}) };
    const patch: Record<string, unknown> = {};
    if (milestone && !already) patch[milestone] = at;
    if (parsed.appVersion && !analytics.appVersion) patch.appVersion = parsed.appVersion;
    if (parsed.channel && !analytics.channel) patch.channel = parsed.channel;
    // The app's own apple_linked report can be lost; the verified token is the authority.
    if (caller.apple && analytics.appleLinkedAt === undefined && !('appleLinkedAt' in patch)) patch.appleLinkedAt = at;
    // Device facts: only the latest coarse values are kept, on the user doc; no event history.
    // Every app open is stored as an event (90 days); the latest is also kept on the user doc for quick reads.
    if (parsed.name === 'app_opened' && at > (typeof analytics.lastOpenedAt === 'number' ? analytics.lastOpenedAt : 0)) patch.lastOpenedAt = at;
    if (parsed.name === 'device_reported') patch.device = { region: parsed.region, osMajor: parsed.osMajor, updatedAt: at };
    // Repeated one-time milestones are not stored again. Sync attempts and app opens are event streams.
    const storeEvent = parsed.name === 'sync_finished' || parsed.name === 'app_opened' || STRAVA_STREAM_EVENTS.has(parsed.name) || SERVER_ONLY_EVENTS.has(parsed.name) || ENUM_EVENTS[parsed.name] !== undefined || (milestone !== undefined && !already);
    if (!snap.exists) tx.set(userRef, { ...user, analytics: patch });
    else if (Object.keys(patch).length) tx.update(userRef, Object.fromEntries(Object.entries(patch).map(([k, v]) => [`analytics.${k}`, v])));
    if (storeEvent) tx.set(eventRef, event);
    return { recorded: storeEvent };
  });
}

/** Server-authoritative milestone; only sets the first occurrence. */
export async function setServerMilestone(db: Firestore, uid: string, field: 'firstSyncReadyAt' | 'assistantConnectedAt' | 'activatedAt', now: number, extra: Record<string, unknown> = {}): Promise<void> {
  const ref = db.collection('users').doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('deleting') === true || snap.get(`analytics.${field}`) !== undefined) return;
    tx.update(ref, { [`analytics.${field}`]: now, ...extra });
  });
}

export async function deleteProductEvents(db: Firestore, uid: string): Promise<void> {
  for (;;) {
    const snap = await db.collection('productEvents').where('uid', '==', uid).limit(400).get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}
