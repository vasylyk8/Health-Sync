import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { CATEGORY_IDS, COVERAGE, DEFAULT_CATEGORIES, PROVIDERS, RETIRED_CATEGORIES, isReviewerUid, type Provider } from './config.js';
import { generateToken, hashToken } from './auth/tokens.js';
import { MAX_RACE_GOALS, type BlobStore, type MetaStore, type RaceGoal, type UserDoc } from './store/types.js';
import { log } from './log.js';
import { isExtType } from './sources/store.js';
import { deleteProductEvents } from './analytics/events.js';
import { analyticsContribution, holdContribution, isRecentRestore, writeContribution } from './analytics/archive.js';
import { INSIGHTS_ASK_DAYS, INSIGHTS_CURRENT_NOTICE, INSIGHTS_MIN_GAP_MS, INSIGHTS_NOTICE_VERSIONS } from './analytics/contract.js';
import { createHash, randomBytes } from 'node:crypto';

export class AccountError extends Error {
  constructor(readonly code: 'invalid-argument' | 'failed-precondition' | 'not-found' | 'unavailable' | 'resource-exhausted', message: string) {
    super(message);
  }
}

export function parseProvider(value: unknown): Provider {
  if (typeof value !== 'string' || !(PROVIDERS as readonly string[]).includes(value)) {
    throw new AccountError('invalid-argument', `provider must be one of ${PROVIDERS.join(', ')}`);
  }
  return value as Provider;
}

/** Older iPhones report Ukraine's capital as "Europe/Kiev"; it is the same zone as "Europe/Kyiv", so it is counted as one. */
export const canonicalTz = (zone: string) => (zone === 'Europe/Kiev' ? 'Europe/Kyiv' : zone);

/** Creates the user document on first launch (idempotent) and records the phone's timezone. */
export async function registerDevice(db: Firestore, uid: string, tz: unknown): Promise<{ generation: number }> {
  const zone = typeof tz === 'string' && tz.length <= 64 ? canonicalTz(tz) : null;
  const ref = db.collection('users').doc(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const user = snap.data() as UserDoc;
      if (user.deleting) throw new AccountError('failed-precondition', 'This account is being deleted.');
      if (zone && zone !== user.tz) tx.update(ref, { tz: zone });
      return { generation: user.generation };
    }
    const doc: UserDoc = { generation: 1, deleting: false, createdAt: Date.now(), lastVisibleAt: null, tz: zone, connections: {}, links: {} };
    tx.set(ref, doc);
    return { generation: 1 };
  });
}

/**
 * Creates a new secret connector link for a provider, revoking any previous one. The raw token
 * is returned once and never stored; the app keeps it in the Keychain.
 */
export async function createConnectorLink(db: Firestore, uid: string, provider: Provider, baseUrl: string): Promise<{ url: string }> {
  const token = generateToken();
  const hash = hashToken(token);
  const userRef = db.collection('users').doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    // A signed-in account without a user document (the app fell back to a new account after the old one was removed)
    // is registered here instead of failing: the document is what registerDevice would have created.
    const user = snap.exists ? (snap.data() as UserDoc) : null;
    if (user?.deleting) throw new AccountError('failed-precondition', 'This account is being deleted.');
    const old = user?.links?.[provider];
    if (old) tx.delete(db.collection('tokens').doc(old.tokenHash));
    tx.set(db.collection('tokens').doc(hash), { uid, provider, createdAt: Date.now() });
    // Recorded when the user gave per-provider consent in the app and requested the link.
    const link = { tokenHash: hash, createdAt: Date.now(), consentAt: Date.now() };
    if (user) tx.update(userRef, { [`links.${provider}`]: link });
    else tx.set(userRef, { generation: 1, deleting: false, createdAt: Date.now(), lastVisibleAt: null, tz: null, connections: {}, links: { [provider]: link } } satisfies UserDoc);
  });
  log.info('link created', { uid, provider });
  return { url: `${baseUrl.replace(/\/$/, '')}/mcp/${token}` };
}

export async function disconnect(db: Firestore, uid: string, provider: Provider): Promise<void> {
  // The shared review account must stay connected for every reviewer; password rotation revokes grants instead.
  if (isReviewerUid(uid)) { log.info('disconnect ignored for review account', { uid, provider }); return; }
  const userRef = db.collection('users').doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) return;
    const old = (snap.data() as UserDoc).links?.[provider];
    if (old) tx.delete(db.collection('tokens').doc(old.tokenHash));
    tx.update(userRef, { [`links.${provider}`]: FieldValue.delete(), [`connections.${provider}`]: FieldValue.delete(),
      [`oauthEpochs.${provider}`]: FieldValue.increment(1) });
  });
  log.info('disconnected', { uid, provider });
}

/**
 * Step 1 of deletion, synchronous: stop all access immediately. The data itself is removed by
 * `purgeUserData`, which runs as a retried background task.
 */
export async function beginDeletion(db: Firestore, uid: string): Promise<void> {
  if (isReviewerUid(uid)) { log.info('deletion ignored for review account', { uid }); return; }
  const userRef = db.collection('users').doc(uid);
  // The account's identifier-free share of recent product numbers, so they do not shift when its data is removed.
  // Best effort: analytics must never block or fail a deletion.
  const now = Date.now();
  const contribution = await analyticsContribution(db, uid, now).catch((err: { code?: string }) => {
    log.warn('analytics problem', { check: 'archive_failed', code: err.code ?? 'internal' });
    return null;
  });
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) return;
    const user = snap.data() as UserDoc;
    const archivable = contribution && !user.deleting && user.analytics?.archivedAt === undefined;
    // A reinstall's throwaway account (deleted as it switches to an existing account) is held until that account reports itself.
    const archive = !archivable ? {} : isRecentRestore(user.analytics, now) ? holdContribution(db, tx, uid, contribution, now) : writeContribution(db, tx, contribution, now);
    for (const link of Object.values(user.links ?? {})) if (link) tx.delete(db.collection('tokens').doc(link.tokenHash));
    tx.update(userRef, { deleting: true, generation: user.generation + 1, links: {}, connections: {}, ...archive });
  });
  log.info('deletion started', { uid });
}

export interface PurgeDeps {
  db: Firestore;
  incoming: BlobStore;
  data: BlobStore;
  deleteAuthUser: (uid: string) => Promise<void>;
  /** Runs first: integrations that must act outside KROK before their data goes (Strava: queue the token revoke). */
  beforeDelete?: (uid: string) => Promise<void>;
}

/** Step 2 of deletion: remove every stored byte. Idempotent, safe to retry. */
export async function purgeUserData(deps: PurgeDeps, uid: string): Promise<void> {
  const { db } = deps;
  await deps.beforeDelete?.(uid);
  // Tokens pointing at this user, in case any were created concurrently.
  const tokens = await db.collection('tokens').where('uid', '==', uid).get();
  await Promise.all(tokens.docs.map((d) => d.ref.delete()));
  // OAuth credentials and device authorizations live outside the user's subtree and must not survive deletion.
  for (const collection of ['oauthCredentials', 'oauthDeviceCodes'] as const) {
    for (;;) {
      const docs = await db.collection(collection).where('uid', '==', uid).limit(400).get();
      if (docs.empty) break;
      const batch = db.batch();
      docs.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }
  await deleteProductEvents(db, uid);
  // The private day sets (who was active on which day, for 7- and 28-day counts) must not keep the id.
  for (const field of ['active', 'syncing', ...PROVIDERS.map((p) => `activeByProvider.${p}`)]) {
    const sets = await db.collection('analyticsDaySets').where(field, 'array-contains', uid).get();
    await Promise.all(sets.docs.map((d) => d.ref.update({ [field]: FieldValue.arrayRemove(uid) })));
  }
  await deps.incoming.deletePrefix(`incoming/${uid}/`);
  await deps.data.deletePrefix(`data/${uid}/`);
  for (;;) {
    const logs = await db.collection('accessLog').where('uid', '==', uid).limit(400).get();
    if (logs.empty) break;
    const batch = db.batch();
    logs.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  // Late uploads may have been written after the prefix delete; the user doc (deleting=true)
  // blocks new publishes, so delete it last.
  await db.recursiveDelete(db.collection('users').doc(uid));
  await deps.deleteAuthUser(uid).catch((err: { code?: string }) => {
    if (err.code !== 'auth/user-not-found') throw err;
  });
  log.info('user purged', { uid });
}

export interface Status {
  registered: boolean;
  deleting: boolean;
  /** Providers whose link has been used at least once ("Set up"). */
  setUp: Record<string, boolean>;
  /** When the most recent data became queryable by the AI (ms), or null. */
  lastVisibleAt: number | null;
  /** Earliest date the AI can see for types whose full history is synced (ms), or null. */
  historySyncedBackTo: number | null;
  /** Number of data types with queryable data. */
  typesWithData: number;
  /** Consent categories switched on. */
  categories: string[];
  /** "Help us build a better KROK": whether it is on, whether the app should offer it, and whether to show it now. */
  insights: { on: boolean; offered: boolean; askAgain: boolean };
}

/**
 * Whether "Help us build a better KROK" is offered to this account: to everyone once the feature is switched on,
 * otherwise only to the listed test accounts (labels: first 8 hex characters of sha256(uid), as the
 * analytics-internal task prints them). Review and monitor accounts never count as testers.
 */
export function insightsOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  return featureOfferedTo(uid, enabled, testers);
}

/**
 * Whether a switched feature is offered to this account: to everyone once it is on, otherwise only to the listed test
 * accounts (labels as for insightsOfferedTo). Review and monitor accounts never count as testers.
 */
export function featureOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (enabled) return true;
  if (isReviewerUid(uid)) return false;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).includes(label);
}

/**
 * Whether the app should show the insights screen now (see INSIGHTS_ASK_DAYS): at sign-up, then after each "Not now"
 * from day 7, 14 and 30 after sign-up, at least a week apart. Someone who said yes to an older notice is shown the
 * current one once (a "Not now" keeps their earlier yes, without what the newer notice adds).
 */
export function insightsAskAgain(i: UserDoc['insights'], offered: boolean, now: number, signedUpAt: number = now): boolean {
  if (!offered) return false;
  if (i?.on) return i.noticeVersion !== INSIGHTS_CURRENT_NOTICE && i.noticeSeen !== INSIGHTS_CURRENT_NOTICE;
  if (!i) return true;
  const declines = i.declines ?? 0;
  if (i.withdrawnAt !== undefined || declines >= INSIGHTS_ASK_DAYS.length) return false;
  if (declines === 0) return true;
  if (i.declinedAt !== undefined && now - i.declinedAt < INSIGHTS_MIN_GAP_MS) return false;
  return now >= signedUpAt + INSIGHTS_ASK_DAYS[declines]! * 86_400_000;
}

/** What the app shows on its home screen. Everything comes from server-side published state. */
export async function getStatus(db: Firestore, uid: string, opts: { insightsOffered?: boolean; now?: number } = {}): Promise<Status> {
  const offered = opts.insightsOffered === true, now = opts.now ?? Date.now();
  const ref = db.collection('users').doc(uid);
  const [snap, types] = await Promise.all([ref.get(), ref.collection('types').select('coverage').get()]);
  if (!snap.exists) return { registered: false, deleting: false, setUp: {}, lastVisibleAt: null, historySyncedBackTo: null, typesWithData: 0, categories: DEFAULT_CATEGORIES, insights: { on: false, offered, askAgain: false } };
  const user = snap.data() as UserDoc;
  let earliest: number | null = null;
  let withData = 0;
  // Home's sync state is about Apple Health: another service's area (ext.*) has its own connection status.
  for (const t of types.docs.filter((d) => !isExtType(d.id))) {
    const cov = t.get('coverage') as { caughtUp?: boolean; earliest?: number | null } | undefined;
    if (cov?.earliest != null) withData++;
    if (cov?.caughtUp && cov.earliest != null) earliest = earliest === null ? cov.earliest : Math.min(earliest, cov.earliest);
  }
  return {
    registered: true,
    deleting: user.deleting,
    setUp: Object.fromEntries(PROVIDERS.map((p) => [p, !!user.connections?.[p]])),
    lastVisibleAt: user.lastVisibleAt ?? null,
    historySyncedBackTo: earliest,
    typesWithData: withData,
    categories: (user.categories ?? DEFAULT_CATEGORIES).filter((c) => !RETIRED_CATEGORIES.has(c)),
    insights: { on: user.insights?.on === true, offered, askAgain: insightsAskAgain(user.insights, offered, now, user.createdAt ?? now) },
  };
}

/**
 * Whether the server already has a batch: processed (any outcome) or still waiting in the incoming
 * bucket. Lets the phone tell "already uploaded" apart from a real rejection when Storage answers
 * `unauthorized` (its rules only allow creating an object once).
 */
export async function batchExists(deps: { meta: MetaStore; incoming: BlobStore }, uid: string, batchId: unknown): Promise<boolean> {
  if (typeof batchId !== 'string' || !/^[0-9a-f-]{36}$/.test(batchId)) throw new AccountError('invalid-argument', 'batchId must be a batch UUID.');
  if ((await deps.meta.batchState(uid, batchId)) !== null) return true;
  return deps.incoming.exists(`incoming/${uid}/${batchId}.ndjson.gz`);
}

/**
 * Finishes deletions that never completed: accounts marked `deleting` whose background purge did not
 * run (the task could not be queued, or kept failing). Purging is idempotent, so this is safe to run
 * repeatedly and alongside the normal purge task. One account failing does not stop the others.
 */
export async function sweepDeletions(deps: PurgeDeps, limit = 20): Promise<{ purged: number; failed: number }> {
  const snap = await deps.db.collection('users').where('deleting', '==', true).limit(limit).get();
  let purged = 0;
  let failed = 0;
  for (const doc of snap.docs) {
    try {
      await purgeUserData(deps, doc.id);
      purged++;
    } catch (err) {
      failed++;
      log.error('sweep purge failed', { uid: doc.id, code: (err as { code?: string }).code ?? 'internal' });
    }
  }
  return { purged, failed };
}

/** Validates a list of consent category ids; "core" is always on. */
export function parseCategories(value: unknown): string[] {
  // Ids of removed categories (sent by an old app build or kept in its saved choice) are ignored, not an error.
  if (Array.isArray(value)) value = value.filter((c) => !RETIRED_CATEGORIES.has(c as string));
  if (!Array.isArray(value) || value.some((c) => typeof c !== 'string' || !CATEGORY_IDS.has(c))) {
    throw new AccountError('invalid-argument', `categories must be a list of: ${[...CATEGORY_IDS].join(', ')}`);
  }
  return [...new Set<string>(['core', ...(value as string[])])].sort();
}

/** Removes every stored byte and index entry of the types in one consent category. Idempotent. */
export async function purgeCategoryData(deps: { meta: MetaStore; data: BlobStore }, uid: string, category: string): Promise<void> {
  for (const t of COVERAGE.types) {
    if ((t.category ?? 'core') !== category) continue;
    await deps.data.deletePrefix(`data/${uid}/${t.id}/`);
    await deps.meta.deleteManifest(uid, t.id);
  }
}

/** Deletes the stored bytes and the manifest of one retired batch type of one user. Idempotent. */
export async function purgeRetiredType(deps: { meta: MetaStore; data: BlobStore }, uid: string, type: string): Promise<void> {
  await deps.data.deletePrefix(`data/${uid}/${type}/`);
  await deps.meta.deleteManifest(uid, type);
}

/** Drops ids of removed categories from the user's saved choice. */
export async function stripRetiredCategories(db: Firestore, uid: string): Promise<void> {
  const ref = db.collection('users').doc(uid);
  const cats = (await ref.get()).get('categories') as string[] | undefined;
  if (cats?.some((c) => RETIRED_CATEGORIES.has(c))) await ref.update({ categories: cats.filter((c) => !RETIRED_CATEGORIES.has(c)) });
}

/**
 * Stores which categories the user switched on. Data of a category that was switched off is deleted now
 * (the app re-sends it from the beginning if the category is switched on again).
 */
export async function setCategories(db: Firestore, deps: { meta: MetaStore; data: BlobStore }, uid: string, value: unknown): Promise<{ categories: string[]; removed: string[] }> {
  const next = parseCategories(value);
  const ref = db.collection('users').doc(uid);
  const previous = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AccountError('failed-precondition', 'Register the device first.');
    const user = snap.data() as UserDoc;
    if (user.deleting) throw new AccountError('failed-precondition', 'This account is being deleted.');
    tx.update(ref, { categories: next });
    return user.categories ?? DEFAULT_CATEGORIES;
  });
  const removed = previous.filter((c) => !next.includes(c));
  for (const category of removed) await purgeCategoryData(deps, uid, category);
  log.info('categories set', { uid, categories: next.join(','), removed: removed.join(',') });
  return { categories: next, removed };
}

const RACE_ID_RE = /^[a-z0-9-]{1,40}$/;

export interface RaceGoalInput { raceId: string; raceName: string; raceDate: string; goalSeconds: number | null }

/** Strictly validates the `setRaceGoal` payload. */
export function parseRaceGoal(value: unknown): RaceGoalInput {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  if (typeof v.raceId !== 'string' || !RACE_ID_RE.test(v.raceId)) throw bad('raceId must match [a-z0-9-]{1,40}.');
  // eslint-disable-next-line no-control-regex
  if (typeof v.raceName !== 'string' || v.raceName.trim().length < 1 || v.raceName.length > 60 || /[\u0000-\u001f\u007f]/.test(v.raceName)) throw bad('raceName must be 1-60 characters without control characters.');
  const ms = typeof v.raceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.raceDate) ? Date.parse(v.raceDate + 'T00:00:00Z') : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== v.raceDate) throw bad('raceDate must be a date like 2026-10-11.');
  const g = v.goalSeconds;
  if (g !== null && (typeof g !== 'number' || !Number.isInteger(g) || g < 600 || g > 86_400)) throw bad('goalSeconds must be an integer from 600 to 86400, or null.');
  return { raceId: v.raceId, raceName: v.raceName.trim(), raceDate: v.raceDate as string, goalSeconds: g };
}

/** Stores (or, with goalSeconds null, clears) the expected finish time of one race. */
export async function setRaceGoal(db: Firestore, uid: string, value: unknown, now = Date.now()): Promise<{ races: number }> {
  const input = parseRaceGoal(value);
  const ref = db.collection('users').doc(uid);
  const races = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AccountError('failed-precondition', 'Register the device first.');
    const user = snap.data() as UserDoc;
    if (user.deleting) throw new AccountError('failed-precondition', 'This account is being deleted.');
    const current = user.raceGoals ?? {};
    if (input.goalSeconds === null) {
      if (input.raceId in current) tx.update(ref, { [`raceGoals.${input.raceId}`]: FieldValue.delete() });
      return Object.keys(current).filter((k) => k !== input.raceId).length;
    }
    if (!(input.raceId in current) && Object.keys(current).length >= MAX_RACE_GOALS) {
      throw new AccountError('failed-precondition', `At most ${MAX_RACE_GOALS} race goals can be stored. Remove one first.`);
    }
    const goal: RaceGoal = { raceName: input.raceName, raceDate: input.raceDate, goalSeconds: input.goalSeconds, updatedAt: now };
    tx.update(ref, { [`raceGoals.${input.raceId}`]: goal });
    return new Set([...Object.keys(current), input.raceId]).size;
  });
  log.info('race goal set', { uid, cleared: input.goalSeconds === null });
  return { races };
}


export type InsightsAnswer = 'yes' | 'not_now' | 'off';
const APP_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/;

/** Strictly validates the `setInsightsConsent` payload. A yes must name the notice version the app showed. */
export function parseInsightsConsent(value: unknown): { answer: InsightsAnswer; noticeVersion?: string; appVersion?: string } {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  const unknown = Object.keys(v).filter((k) => !['answer', 'noticeVersion', 'appVersion'].includes(k));
  if (unknown.length) throw bad(`Unsupported field: ${unknown[0]}`);
  if (v.answer !== 'yes' && v.answer !== 'not_now' && v.answer !== 'off') throw bad('answer must be yes, not_now or off.');
  if (v.appVersion !== undefined && (typeof v.appVersion !== 'string' || !APP_VERSION_RE.test(v.appVersion))) throw bad('appVersion is invalid.');
  if (v.answer === 'yes' && (typeof v.noticeVersion !== 'string' || !(INSIGHTS_NOTICE_VERSIONS as readonly string[]).includes(v.noticeVersion))) throw bad('noticeVersion is not a current notice.');
  return { answer: v.answer, ...(v.answer === 'yes' ? { noticeVersion: v.noticeVersion as string } : {}), ...(v.appVersion ? { appVersion: v.appVersion as string } : {}) };
}

/**
 * Records the answer to "Help us build a better KROK". Every answer is logged in users/{uid}/consents (deleted with the
 * account). Turning it off deletes the insights profile in the same transaction; the profile job re-checks consent
 * before every write, so a run already in progress cannot bring it back. Turning it off is always accepted, even
 * when the feature is switched off on the server.
 */
export async function setInsightsConsent(db: Firestore, uid: string, value: unknown, opts: { offered: boolean; now?: number }): Promise<{ on: boolean }> {
  const input = parseInsightsConsent(value);
  const now = opts.now ?? Date.now();
  if (input.answer !== 'off' && !opts.offered) throw new AccountError('failed-precondition', 'This option is not available yet.');
  const ref = db.collection('users').doc(uid);
  const on = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AccountError('failed-precondition', 'Register the device first.');
    const user = snap.data() as UserDoc;
    if (user.deleting) throw new AccountError('failed-precondition', 'This account is being deleted.');
    const prev = user.insights;
    let next: NonNullable<UserDoc['insights']>;
    if (input.answer === 'yes') {
      next = { ...(prev ?? {}), on: true, at: now, noticeVersion: input.noticeVersion!, label: prev?.label ?? randomBytes(5).toString('hex') };
      delete next.withdrawnAt;
    } else if (input.answer === 'not_now') {
      // Shown an updated notice while already in: keep the earlier yes (without what the update adds), do not ask again.
      if (prev?.on) {
        tx.update(ref, { 'insights.noticeSeen': INSIGHTS_CURRENT_NOTICE });
        tx.set(ref.collection('consents').doc(), { kind: 'insights', answer: 'not_now', at: now, noticeVersion: INSIGHTS_CURRENT_NOTICE, keptVersion: prev.noticeVersion ?? null, ...(input.appVersion ? { appVersion: input.appVersion } : {}) });
        return true;
      }
      next = { ...(prev ?? {}), on: false, at: now, declines: (prev?.declines ?? 0) + 1, declinedAt: now };
    } else {
      next = { ...(prev ?? {}), on: false, at: now, ...(prev?.on ? { withdrawnAt: now } : {}) };
      tx.delete(ref.collection('insights').doc('profile'));
    }
    tx.update(ref, { insights: next });
    tx.set(ref.collection('consents').doc(), { kind: 'insights', answer: input.answer, at: now, ...(input.noticeVersion ? { noticeVersion: input.noticeVersion } : {}), ...(input.appVersion ? { appVersion: input.appVersion } : {}) });
    return next.on;
  });
  log.info('insights consent', { uid, op: input.answer });
  return { on };
}
