/**
 * Strava's notice that an athlete removed KROK in Strava's own settings (docs/STRAVA.md, "Removed on Strava").
 *
 * Strava has one webhook subscription per API app (created by scripts/tasks/strava-webhook.mjs at deploy). It first
 * checks the callback with a GET carrying KROK's verify token, then POSTs events. KROK holds only `activity:write`, so the
 * only event it acts on is the athlete's deauthorization ({object_type: "athlete", updates: {authorized: "false"}});
 * everything else is ignored and nothing from the event is stored or logged.
 *
 * Events are not signed, so a notice alone never removes anything: the connection is removed only after Strava refuses
 * that connection's own refresh token (confirmAccess). Removing it frees the athlete's place under the cap.
 */
import { createHash } from 'node:crypto';
import { readAthleteId } from './client.js';
import { athleteKeyOf, type StravaStore } from './store.js';
import { confirmAccess, type TokenDeps } from './tokens.js';
import { log } from '../log.js';

/** The verify token Strava echoes when the subscription is created: derived from the client secret, so nothing new to keep. */
export const webhookVerifyToken = (clientSecret: string) => createHash('sha256').update(`krok-strava-webhook:${clientSecret}`).digest('hex').slice(0, 32);

const one = (v: unknown): string | null => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : null);

/** Strava's subscription check: the challenge to echo back, or null when the request is not Strava's check for KROK. */
export function answerValidation(query: Record<string, unknown>, verifyToken: string): string | null {
  const mode = one(query['hub.mode']), token = one(query['hub.verify_token']), challenge = one(query['hub.challenge']);
  if (mode !== 'subscribe' || !token || token !== verifyToken || !challenge || challenge.length > 200) return null;
  return challenge;
}

/** The athlete key of a deauthorization event, or null for any other event. */
export function readDeauthEvent(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.object_type !== 'athlete') return null;
  const updates = b.updates as Record<string, unknown> | undefined;
  if (!updates || typeof updates !== 'object' || String(updates.authorized) !== 'false') return null;
  const id = readAthleteId(b.owner_id) ?? readAthleteId(b.object_id);
  return id ? athleteKeyOf(id) : null;
}

export interface DeauthDeps {
  store: StravaStore;
  tokens: TokenDeps;
  /** The user's current account generation, or null when the account is missing or being deleted. */
  userGeneration: (uid: string) => Promise<number | null>;
  record?: (uid: string, name: 'strava_disconnected', fields: { reason: 'removed_on_strava' }) => Promise<void>;
}

/**
 * Removes the connections of this athlete that Strava confirms it no longer accepts. Throws when Strava cannot be
 * reached (the task is retried). Returns how many were removed.
 */
export async function handleDeauth(deps: DeauthDeps, athleteKey: string): Promise<number> {
  let removed = 0;
  for (const uid of await deps.store.usersForAthlete(athleteKey)) {
    const conn = await deps.store.getConnection(uid);
    const generation = await deps.userGeneration(uid);
    if (!conn || generation === null) continue;
    const answer = await confirmAccess(deps.tokens, { uid, generation, connGen: conn.connGen });
    if (answer !== 'revoked') continue;
    // Strava already ended the access, so there is nothing to revoke: only KROK's copy goes.
    if (!(await deps.store.removeIf(uid, conn.connGen))) continue;
    removed++;
    log.info('strava disconnected', { uid, reason: 'removed_on_strava' });
    await deps.record?.(uid, 'strava_disconnected', { reason: 'removed_on_strava' }).catch(() => undefined);
  }
  return removed;
}
