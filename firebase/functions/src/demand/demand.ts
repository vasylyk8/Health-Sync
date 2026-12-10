import express, { type Request } from 'express';
import { createHash } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { TOKEN_RE, hashToken, type RateLimiter } from '../auth/tokens.js';
import { AnalyticsQueryError } from '../analytics/query.js';
import { log } from '../log.js';

/**
 * Android demand test: how many new visitors pick iPhone vs Android, and an opt-in "email me if Android launches" list.
 *
 * Privacy: no cookies, no browser storage, no IP addresses. Connect-page visits are counted once per OAuth connection
 * attempt (the request the assistant started), by a hash of its ID, with the assistant read from our own server record
 * and only a coarse device class (iphone / android / computer). Other pages only add to daily totals. Emails are kept
 * apart from everything else, never linked to an account or an attempt, and deleted 12 months after sign-up.
 */

export const APP_STORE_URL = 'https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913';
/** App Store Connect campaign provider token: every counted link carries ct=<button>, so App Store Connect shows installs per button. */
export const APP_STORE_PROVIDER_TOKEN = '127201509';
/** The wording version people agreed to; bump when the sign-up notice or privacy section changes. */
export const CONSENT_VERSION = '2026-12-10';
export const WAITLIST_TTL_MS = 365 * 86_400_000;
const ATTEMPT_TTL_MS = 400 * 86_400_000;
const DAILY_TTL_MS = 800 * 86_400_000;
const MIN_FILL_MS = 1_500;

export const CHOICES = ['iphone', 'android'] as const;
export const SOURCES = ['garmin', 'samsung', 'pixel_fitbit', 'other_app', 'phone_only'] as const;
/** Where an App Store button or QR code was. Anything else is counted as "other". */
export const STORE_LINKS = ['connect_qr', 'connect_link', 'connect_mobile', 'home', 'home_qr', 'home_bottom', 'header', 'setup', 'other'] as const;
/** Website pages whose visits are added to daily totals (by device class only). */
export const PAGES = ['home', 'setup', 'android'] as const;
/** Copy buttons on the website. */
export const COPIES = ['claude_url'] as const;
export const SURFACES = ['connect', 'android_page'] as const;
export type Device = 'iphone' | 'android' | 'computer';

/** Coarse device class from the user agent. Nothing else from it is kept. iPads that report a Mac count as computers. */
export function deviceOf(userAgent: string | undefined): Device {
  const ua = userAgent ?? '';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPod|iPad/i.test(ua)) return 'iphone';
  return 'computer';
}

export function appStoreUrl(link: string): string {
  if (!APP_STORE_PROVIDER_TOKEN) return APP_STORE_URL;
  const u = new URL(APP_STORE_URL);
  u.searchParams.set('pt', APP_STORE_PROVIDER_TOKEN);
  u.searchParams.set('ct', link);
  u.searchParams.set('mt', '8');
  return u.href;
}

/** A plausible single email address, lowercased. Returns null for anything else. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/.test(email)) return null;
  return email;
}

const dayKey = (at: number) => new Date(at).toISOString().slice(0, 10);
const pick = <T extends string>(list: readonly T[], v: unknown): T | undefined => (list as readonly unknown[]).includes(v) ? v as T : undefined;
export const emailKey = (email: string) => createHash('sha256').update(`krok-android-waitlist:${email}`).digest('hex');

interface Pending { provider?: string; expires?: number; used?: boolean }

export interface Attempt {
  at: number; assistant: string; device: Device;
  choice?: (typeof CHOICES)[number]; source?: (typeof SOURCES)[number]; signedUp?: boolean; connected?: boolean;
}

export class DemandStore {
  constructor(private readonly db: Firestore, private readonly now = Date.now) {}

  /** The assistant that started this connection attempt, from our own record; null when the request is unknown. */
  private async assistantOf(request: string): Promise<string | null> {
    if (!TOKEN_RE.test(request)) return null;
    const p = (await this.db.doc(`oauthRequests/${hashToken(request)}`).get()).data() as Pending | undefined;
    // A used request is fine: consent finished in this attempt. An expired one still names its assistant.
    return p ? (p.provider === 'claude' || p.provider === 'chatgpt' ? p.provider : 'other') : null;
  }

  /** Records one connect-page event for an attempt. Returns false when the attempt is unknown. */
  async attemptEvent(request: string, kind: 'view' | 'choice' | 'source', value: unknown, userAgent: string | undefined): Promise<boolean> {
    const assistant = await this.assistantOf(request);
    if (!assistant) return false;
    const ref = this.db.doc(`demandAttempts/${hashToken(request)}`);
    const now = this.now();
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as Attempt | undefined;
      const base: Attempt = current ?? { at: now, assistant, device: deviceOf(userAgent) };
      const next: Attempt & { expireAt: Date } = { ...base, expireAt: new Date(base.at + ATTEMPT_TTL_MS) };
      if (kind === 'choice') { const c = pick(CHOICES, value); if (c) next.choice = c; }
      if (kind === 'source') { const s = pick(SOURCES, value); if (s) next.source = s; }
      tx.set(ref, next);
    });
    return true;
  }

  /** Called after an assistant connection was approved in this attempt (an existing user, or a new one who just set up). */
  async markConnected(request: string): Promise<void> {
    if (!TOKEN_RE.test(request)) return;
    const ref = this.db.doc(`demandAttempts/${hashToken(request)}`);
    const snap = await ref.get();
    if (snap.exists) await ref.update({ connected: true });
  }

  async countStoreLink(link: string): Promise<void> {
    const key = pick(STORE_LINKS, link) ?? 'other';
    await this.addDaily({ appStore: { [key]: FieldValue.increment(1) } });
  }

  /** A website page visit, added to the day's total for that page and device class. Nothing else about the visit is kept. */
  async countPage(page: string, userAgent: string | undefined): Promise<boolean> {
    const key = pick(PAGES, page);
    if (!key) return false;
    await this.addDaily({ pages: { [`${key}_${deviceOf(userAgent)}`]: FieldValue.increment(1) } });
    return true;
  }

  async countCopy(what: string): Promise<boolean> {
    const key = pick(COPIES, what);
    if (!key) return false;
    await this.addDaily({ copies: { [key]: FieldValue.increment(1) } });
    return true;
  }

  /** One merge write: nested maps of increments plus the day's own fields. */
  private async addDaily(fields: Record<string, Record<string, FieldValue>>) {
    const date = dayKey(this.now());
    await this.db.doc(`demandDaily/${date}`).set({ date, expireAt: new Date(Date.parse(`${date}T00:00:00Z`) + DAILY_TTL_MS), ...fields }, { merge: true });
  }

  /**
   * Adds an email to the Android list. Silent about duplicates (the same answer either way). The workout-source answer
   * is counted only as a daily total (or on the attempt), never stored with the email.
   */
  async signUp(input: { email: string; surface: (typeof SURFACES)[number]; request?: string; source?: unknown }): Promise<void> {
    const now = this.now();
    let assistant = 'direct';
    if (input.request) {
      const a = await this.assistantOf(input.request);
      if (a) {
        assistant = a;
        const ref = this.db.doc(`demandAttempts/${hashToken(input.request)}`);
        const snap = await ref.get();
        if (snap.exists) {
          const source = pick(SOURCES, input.source);
          await ref.update({ signedUp: true, choice: 'android', ...(source ? { source } : {}) });
        }
      }
    }
    const ref = this.db.doc(`androidWaitlist/${emailKey(input.email)}`);
    const created = await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) return false;
      tx.set(ref, { email: input.email, surface: input.surface, assistant, consentVersion: CONSENT_VERSION, createdAt: now, expireAt: new Date(now + WAITLIST_TTL_MS) });
      return true;
    });
    if (!created) return;
    const source = input.request ? undefined : pick(SOURCES, input.source);
    await this.addDaily({ signups: { [input.surface]: FieldValue.increment(1) }, ...(source ? { sources: { [source]: FieldValue.increment(1) } } : {}) });
  }
}

/** Routes for /go/ios (counted App Store redirect) and /oauth/demand/* (page events and sign-ups). No IPs are used. */
export function createDemandRouter(store: DemandStore, limiter: RateLimiter, allowedOrigins: string[]) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); next(); });
  app.use(express.json({ limit: '4kb' }));
  const fromOurPages = (req: Request) => allowedOrigins.includes(String(req.headers.origin ?? ''));
  const swallow = (what: string) => (error: unknown) => log.warn('demand write failed', { op: what, code: (error as { code?: string }).code ?? 'error' });

  app.get('/go/ios', async (req, res) => {
    // Never fail the redirect: counting is best effort.
    if (await limiter.hit('demand_store', 600, 60_000).catch(() => false)) await store.countStoreLink(String(req.query.src ?? '')).catch(swallow('store'));
    res.redirect(302, appStoreUrl(pick(STORE_LINKS, req.query.src) ?? 'other'));
  });

  app.post('/oauth/demand/event', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!fromOurPages(req) || typeof body.request !== 'string' || !['view', 'choice', 'source'].includes(String(body.kind))) { res.status(204).end(); return; }
    if (await limiter.hit('demand_event', 600, 60_000).catch(() => false)) {
      await store.attemptEvent(body.request, body.kind as 'view' | 'choice' | 'source', body.value, req.headers['user-agent']).catch(swallow('event'));
    }
    res.status(204).end();
  });

  app.post('/oauth/demand/page', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (fromOurPages(req) && await limiter.hit('demand_page', 600, 60_000).catch(() => false)) {
      if (body.action === 'copy') await store.countCopy(String(body.what ?? '')).catch(swallow('copy'));
      else await store.countPage(String(body.page ?? ''), req.headers['user-agent']).catch(swallow('page'));
    }
    res.status(204).end();
  });

  app.post('/oauth/demand/signup', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!fromOurPages(req)) { res.status(403).json({ error: 'forbidden', message: 'Open this page on the KROK website to sign up.' }); return; }
    const email = normalizeEmail(body.email);
    if (!email) { res.status(400).json({ error: 'invalid_email', message: 'Enter a valid email address.' }); return; }
    const surface = pick(SURFACES, body.surface) ?? 'android_page';
    // Bots: a filled hidden field or an instant submit get the normal answer and are not stored.
    const bot = (typeof body.website === 'string' && body.website !== '') || typeof body.elapsedMs !== 'number' || body.elapsedMs < MIN_FILL_MS;
    if (!bot) {
      if (!await limiter.hit('demand_signup', 20, 60_000).catch(() => false)) {
        res.status(429).json({ error: 'busy', message: 'Too many sign-ups right now. Try again in a minute.' }); return;
      }
      try {
        await store.signUp({ email, surface, request: typeof body.request === 'string' ? body.request : undefined, source: body.source });
      } catch (error) {
        swallow('signup')(error);
        res.status(503).json({ error: 'unavailable', message: 'Could not save your email. Try again.' }); return;
      }
    }
    res.json({ ok: true });
  });
  return app;
}

// ---- Owner analytics ------------------------------------------------------------------------------

const EMAIL_GOAL = 30;

export interface DemandSummaryInput {
  attempts: Attempt[];
  daily: { appStore?: Record<string, number>; signups?: Record<string, number>; sources?: Record<string, number>; pages?: Record<string, number>; copies?: Record<string, number> }[];
  newEmails: { surface: string; assistant: string }[];
  emailsOnList: number;
}

const add = (into: Record<string, number>, key: string, n = 1) => { into[key] = (into[key] ?? 0) + n; };

/** Pure aggregation behind the android_demand tool (exported for tests). */
export function summarizeDemand(start: string, end: string, input: DemandSummaryInput) {
  const byAssistant: Record<string, number> = {}, byDevice: Record<string, number> = {}, sources: Record<string, number> = {};
  const outcomes = { connected_existing_user: 0, chose_iphone: 0, chose_iphone_then_connected: 0, chose_android: 0, android_email_left: 0, no_action: 0 };
  const choicesByDevice: Record<Device, { iphone: number; android: number }> = { computer: { iphone: 0, android: 0 }, iphone: { iphone: 0, android: 0 }, android: { iphone: 0, android: 0 } };
  for (const a of input.attempts) {
    add(byAssistant, a.assistant); add(byDevice, a.device);
    if (a.source) add(sources, a.source);
    if (a.choice) choicesByDevice[a.device][a.choice]++;
    if (a.choice === 'android') { outcomes.chose_android++; if (a.signedUp) outcomes.android_email_left++; }
    else if (a.choice === 'iphone') { outcomes.chose_iphone++; if (a.connected) outcomes.chose_iphone_then_connected++; }
    else if (a.connected) outcomes.connected_existing_user++;
    else outcomes.no_action++;
  }
  const appStore: Record<string, number> = {}, signupsElsewhere: Record<string, number> = {}, copies: Record<string, number> = {};
  const visits: Record<string, Record<Device | 'total', number>> = {};
  for (const p of PAGES) visits[p] = { total: 0, iphone: 0, android: 0, computer: 0 };
  for (const d of input.daily) {
    for (const [k, v] of Object.entries(d.pages ?? {})) {
      const [page, dev] = k.split('_') as [string, Device];
      if (visits[page] && dev in visits[page]) { visits[page][dev] += v; visits[page].total += v; }
    }
    for (const [k, v] of Object.entries(d.copies ?? {})) add(copies, k, v);
    for (const [k, v] of Object.entries(d.appStore ?? {})) add(appStore, k, v);
    for (const [k, v] of Object.entries(d.signups ?? {})) if (k !== 'connect') add(signupsElsewhere, k, v);
    for (const [k, v] of Object.entries(d.sources ?? {})) add(sources, k, v);
  }
  const chose = outcomes.chose_iphone + outcomes.chose_android;
  const homeVisits = visits.home?.total ?? 0;
  const newBySurface: Record<string, number> = {}, newByAssistant: Record<string, number> = {};
  for (const e of input.newEmails) { add(newBySurface, e.surface); add(newByAssistant, e.assistant); }
  const notes = [
    'Connect-page numbers count connection attempts, not people: one person can start several attempts (a retry, or coming back after installing).',
    'The phone split covers only new visitors who chose a phone; existing users who signed in straight away are left out of it.',
    'This is a floor, not real Android demand: the ChatGPT directory listing says "Apple Health", so most Android users never reach the connect page.',
    'Website visits are anonymous, so internal tests and reviewers cannot be told apart from real visitors here.',
    'Website visits are page loads, not people: a reload or a second visit counts again.',
    'Emails are counted, never listed. Sign-ups are not confirmed by email, so a few may be mistyped or fake.',
  ];
  if (chose < 50) notes.push(`Small sample: ${chose} phone choices. Treat the split as an anecdote.`);
  return {
    period: { start_date: start, end_date: end, timezone: 'UTC' },
    connect_page: {
      attempts: input.attempts.length,
      by_assistant: byAssistant,
      by_device: byDevice,
      outcomes,
      android_share_of_phone_choices: chose ? Math.round((outcomes.chose_android / chose) * 1000) / 1000 : null,
      phone_choices: chose,
      phone_choices_by_device: choicesByDevice,
      visits_from_android_phones: byDevice.android ?? 0,
    },
    android_list: {
      new_emails_in_period: input.newEmails.length,
      new_emails_by_page: newBySurface,
      new_emails_by_assistant: newByAssistant,
      emails_on_list_now: input.emailsOnList,
      what_records_their_workouts: sources,
    },
    app_store_redirects: appStore,
    website: {
      page_visits: visits,
      claude_url_copies: copies.claude_url ?? 0,
      home_app_store_taps_per_visit: homeVisits
        ? Math.round((((appStore.home ?? 0) + (appStore.home_qr ?? 0) + (appStore.home_bottom ?? 0)) / homeVisits) * 1000) / 1000 : null,
    },
    decision_rule: {
      rule: `Review at 6 weeks, then monthly. ${EMAIL_GOAL} emails on the list starts a small feasibility test with about 5 Android volunteers on their own devices; a beta only if their data is good enough. If most use Garmin, consider a direct Garmin connection instead of an Android app. Thin numbers mean "inconclusive", not "no demand".`,
      emails_on_list: input.emailsOnList,
      goal: EMAIL_GOAL,
      status: input.emailsOnList >= EMAIL_GOAL ? 'goal reached: plan the feasibility test' : 'not yet',
    },
    notes,
  };
}

export async function androidDemand(db: Firestore, start: string, end: string) {
  const s = Date.parse(`${start}T00:00:00Z`), e = Date.parse(`${end}T00:00:00Z`) + 86_400_000;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new AnalyticsQueryError('bad_request', 'start_date must be on or before end_date.');
  if (e - s > 400 * 86_400_000) throw new AnalyticsQueryError('bad_request', 'Choose a range of at most 400 days.');
  const [attempts, daily, emails, onList] = await Promise.all([
    db.collection('demandAttempts').where('at', '>=', s).where('at', '<', e).get(),
    db.collection('demandDaily').where('date', '>=', start).where('date', '<=', end).get(),
    db.collection('androidWaitlist').where('createdAt', '>=', s).where('createdAt', '<', e).select('surface', 'assistant').get(),
    // Firestore's TTL removes expired sign-ups within about a day, so the collection size is the list size.
    db.collection('androidWaitlist').count().get(),
  ]);
  return summarizeDemand(start, end, {
    attempts: attempts.docs.map((d) => d.data() as Attempt),
    daily: daily.docs.map((d) => d.data()),
    newEmails: emails.docs.map((d) => ({ surface: String(d.get('surface')), assistant: String(d.get('assistant')) })),
    emailsOnList: onList.data().count,
  });
}
