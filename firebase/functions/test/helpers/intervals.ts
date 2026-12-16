import type { PlannedWorkoutDoc, SyncGuard } from '../../src/finalsurge/store.js';
import { claimable, type ConnectAttempt, type AttemptStatus, type DeliveryState, type IcuDelivery, type IntervalsConnection, type IntervalsStore, type SendSettings } from '../../src/intervals/store.js';
import { providerOf } from '../../src/plans/source.js';
import type { MemoryPlanStore } from './finalsurge.js';

/** In-memory IntervalsStore sharing users and the plannedWorkouts collection with a MemoryPlanStore, as Firestore does. */
export class MemoryIntervalsStore implements IntervalsStore {
  conns = new Map<string, IntervalsConnection>();
  attempts = new Map<string, ConnectAttempt>();
  deliveries = new Map<string, IcuDelivery>(); // `${uid}/${workoutId}`
  beforeWrite?: () => void;
  constructor(readonly fs: MemoryPlanStore) {}

  private planMap(uid: string) { let m = this.fs.plans.get(uid); if (!m) this.fs.plans.set(uid, (m = new Map())); return m; }
  private ok(g: SyncGuard) {
    const u = this.fs.users.get(g.uid), c = this.conns.get(g.uid);
    return !!u && !u.deleting && u.generation === g.generation && !!c && c.connVersion === g.connVersion;
  }

  async getConnection(uid: string) { const c = this.conns.get(uid); return c ? structuredClone(c) : null; }
  async createAttempt(h: string, a: ConnectAttempt) { if (this.attempts.has(h)) throw new Error('exists'); this.attempts.set(h, structuredClone(a)); }
  async takeAttempt(h: string, now: number) {
    const a = this.attempts.get(h);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    a.status = 'used';
    return structuredClone(a);
  }
  async finishAttempt(h: string, status: AttemptStatus, error: string | null) { const a = this.attempts.get(h); if (a) Object.assign(a, { status, error, verifier: '' }); }
  async getAttempt(h: string) { const a = this.attempts.get(h); return a ? structuredClone(a) : null; }
  async connect(uid: string, init: { token: string; athleteId: string; scope: string[] }, now: number) {
    const u = this.fs.users.get(uid);
    if (!u || u.deleting) return null;
    const prev = this.conns.get(uid);
    const connVersion = (prev?.connVersion ?? 0) + 1;
    const same = prev?.athleteId === init.athleteId && prev.status !== 'disconnecting';
    this.conns.set(uid, { provider: 'intervals', connVersion, token: init.token, athleteId: init.athleteId, scope: init.scope, status: 'syncing', errorCode: null,
      connectedAt: now, lastSyncAt: null, lastAttemptAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0, planned: 0, readFrom: null, readTo: null,
      ...(same && prev?.send ? { send: prev.send } : {}) });
    if (!same) this.fs.deleteProvider(uid, 'intervals');
    return { guard: { uid, generation: u.generation, connVersion } };
  }
  async beginDisconnect(uid: string, now: number) {
    const c = this.conns.get(uid);
    if (!c) return false;
    Object.assign(c, { status: 'disconnecting', connVersion: c.connVersion + 1, notBefore: now, leaseUntil: 0, revokeAttempts: 0 });
    this.fs.deleteProvider(uid, 'intervals');
    return true;
  }
  async finishDisconnect(uid: string, connVersion: number) {
    const c = this.conns.get(uid);
    if (c && c.status === 'disconnecting' && c.connVersion === connVersion) {
      this.conns.delete(uid);
      for (const k of [...this.deliveries.keys()]) if (k.startsWith(`${uid}/`)) this.deliveries.delete(k);
    }
  }
  async lease(uid: string, now: number, ms: number) {
    const u = this.fs.users.get(uid), c = this.conns.get(uid);
    if (!u || u.deleting || !c || c.leaseUntil > now) return null;
    c.leaseUntil = now + ms;
    return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: structuredClone(c) };
  }
  async update(g: SyncGuard, patch: Partial<IntervalsConnection>) {
    this.beforeWrite?.();
    if (!this.ok(g)) return false;
    Object.assign(this.conns.get(g.uid)!, patch);
    return true;
  }
  async listPlanned(uid: string, start?: string, end?: string) {
    return [...this.planMap(uid).values()].filter((d) => providerOf(d) === 'intervals' && (!start || d.date >= start) && (!end || d.date <= end)).map((d) => structuredClone(d));
  }
  async writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[]) {
    this.beforeWrite?.();
    if (!this.ok(g)) return false;
    const m = this.planMap(g.uid);
    for (const u of upserts) m.set(u.key, structuredClone(u));
    return true;
  }
  async dueConnections(now: number, limit: number) {
    return [...this.conns.entries()].filter(([, c]) => c.notBefore <= now && c.status !== 'reconnect' && !c.sample && c.leaseUntil <= now).map(([uid]) => uid).slice(0, limit);
  }
  async current(uid: string) {
    const u = this.fs.users.get(uid), c = this.conns.get(uid);
    if (!u || u.deleting || !c) return null;
    return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: structuredClone(c) };
  }
  async setSendSettings(uid: string, send: SendSettings) {
    const c = this.conns.get(uid);
    if (!c || c.status === 'disconnecting') return false;
    c.send = structuredClone(send);
    return true;
  }
  async setWellnessSettings(uid: string, wellness: { restingHr: boolean; hrv: boolean; spo2: boolean }) {
    const c = this.conns.get(uid);
    if (!c || c.status === 'disconnecting') return false;
    c.wellness = structuredClone(wellness);
    return true;
  }
  async getDelivery(uid: string, workoutId: string) { const d = this.deliveries.get(`${uid}/${workoutId}`); return d ? structuredClone(d) : null; }
  async claimDelivery(g: SyncGuard, d: IcuDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number) {
    this.beforeWrite?.();
    if (!this.ok(g)) return null;
    const existing = this.deliveries.get(`${g.uid}/${d.workoutId}`) ?? null;
    if (!claimable(existing, d, replace, staleMs)) return { claimed: false as const, existing: structuredClone(existing!) };
    this.deliveries.set(`${g.uid}/${d.workoutId}`, structuredClone(d));
    return { claimed: true as const };
  }
  async releaseDelivery(g: SyncGuard, workoutId: string) {
    const d = this.deliveries.get(`${g.uid}/${workoutId}`);
    if (!this.ok(g) || d?.state !== 'claimed') return false;
    this.deliveries.delete(`${g.uid}/${workoutId}`);
    return true;
  }
  async recentDeliveries(uid: string, limit: number) {
    return [...this.deliveries.entries()].filter(([k]) => k.startsWith(`${uid}/`)).map(([, d]) => structuredClone(d)).sort((a, b) => b.claimedAt - a.claimedAt).slice(0, limit);
  }
  async updateDelivery(g: SyncGuard, workoutId: string, patch: Partial<IcuDelivery>) {
    this.beforeWrite?.();
    const d = this.deliveries.get(`${g.uid}/${workoutId}`);
    if (!this.ok(g) || !d) return false;
    Object.assign(d, patch);
    return true;
  }
}

/**
 * A fake Intervals.icu API: the token endpoint, the events list and disconnect-app. Event shapes follow the real ones
 * read from the test account (docs/INTERVALS.md). `calls` records method and path only.
 */
export class FakeIntervals {
  athleteId = 'i100001';
  token = 'tok-1';
  /** Scope the token endpoint grants. */
  scope = 'CALENDAR:READ';
  codes = new Map<string, string>(); // code -> PKCE verifier
  events: Record<string, unknown>[] = [];
  revoked = false;
  calls: string[] = [];
  failNext = new Map<string, { status: number; headers?: Record<string, string>; body?: string }>();
  lastQuery: URLSearchParams | null = null;
  /** Activities on the account (the duplicate check reads them; uploads add to them). */
  activities: Record<string, unknown>[] = [];
  /** Uploaded files, with the query they came with. */
  uploads: { bytes: number; query: URLSearchParams }[] = [];
  /** Headers sent with every API answer (e.g. X-RateLimit-*). */
  headers: Record<string, string> = {};
  /** Hashes of files already uploaded (Intervals.icu answers 200 for an identical file). */
  private seen = new Set<string>();

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${url.pathname}`);
    const forced = this.failNext.get(url.pathname);
    if (forced) { this.failNext.delete(url.pathname); return new Response(forced.body ?? '{}', { status: forced.status, headers: forced.headers }); }
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...this.headers } });
    if (url.pathname === '/api/oauth/token') {
      const body = new URLSearchParams(String(init?.body));
      const code = body.get('code') ?? '';
      if (this.codes.get(code) !== body.get('code_verifier') || body.get('client_secret') !== 'secret') return json({ error: 'invalid_grant' }, 400);
      this.codes.delete(code);
      return json({ token_type: 'Bearer', access_token: this.token, scope: this.scope, athlete: { id: this.athleteId, name: 'Test' } });
    }
    const auth = (init?.headers as Record<string, string>)?.Authorization ?? '';
    if (auth !== `Bearer ${this.token}` || this.revoked) return json({ status: 401, error: 'Unauthorized' }, 401);
    if (url.pathname === '/api/v1/disconnect-app' && method === 'DELETE') { this.revoked = true; return json({}); }
    if (url.pathname === '/api/v1/athlete/0/activities' && method === 'GET') {
      this.lastQuery = url.searchParams;
      const oldest = url.searchParams.get('oldest')!, newest = url.searchParams.get('newest')!.slice(0, 10);
      const fields = (url.searchParams.get('fields') ?? '').split(',');
      return json(this.activities.filter((a) => { const d = String(a.start_date_local ?? '').slice(0, 10); return d >= oldest && d <= newest; })
        .map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => fields.includes(k)))));
    }
    if (url.pathname === '/api/v1/athlete/0/activities' && method === 'POST') {
      const file = (init?.body as FormData).get('file') as Blob;
      const bytes = new Uint8Array(await file.arrayBuffer());
      this.uploads.push({ bytes: bytes.length, query: url.searchParams });
      const hash = Buffer.from(bytes).toString('base64');
      if (this.seen.has(hash)) return json({ icu_athlete_id: this.athleteId, id: 'dup', activities: [{ icu_athlete_id: this.athleteId, id: 'i1' }] }, 200);
      this.seen.add(hash);
      const id = `i${this.uploads.length}`;
      return json({ icu_athlete_id: this.athleteId, id, activities: [{ icu_athlete_id: this.athleteId, id }] }, 201);
    }
    const m = /^\/api\/v1\/athlete\/([^/]+)\/events$/.exec(url.pathname);
    if (m) {
      if (m[1] !== this.athleteId) return json({}, 404);
      this.lastQuery = url.searchParams;
      const oldest = url.searchParams.get('oldest')!, newest = url.searchParams.get('newest')!;
      const cats = (url.searchParams.get('category') ?? '').split(',');
      return json(this.events.filter((e) => {
        const d = String(e.start_date_local ?? '').slice(0, 10);
        return (!/^\d{4}-\d{2}-\d{2}$/.test(d) || (d >= oldest && d <= newest)) && (!e.category || cats.includes(String(e.category)));
      }));
    }
    return json({}, 404);
  };
}

const base = (o: { id: number; date: string; time?: string; name: string; type?: string; category?: string; createdBy?: string }) => ({
  id: o.id, uid: `u${o.id}`, athlete_id: 'i100001', created_by_id: o.createdBy ?? 'i100001', category: o.category ?? 'WORKOUT', type: o.type ?? 'Run', name: o.name,
  start_date_local: `${o.date}T${o.time ?? '00:00'}:00`, end_date_local: `${o.date}T23:59:59`, updated: '2026-12-10T10:00:00.000+00:00',
  icu_ctl: 12.3, icu_atl: 20.1, hide_from_athlete: false, athlete_cannot_edit: false, paired_activity_id: null, external_id: null,
});

/** Real-shaped events (resolve=true): pace km repeats, %LTHR intervals, text only, a race. */
export function sampleEvents(day: (offset: number) => string) {
  return {
    km: { ...base({ id: 101, date: day(2), name: 'Km repeats', createdBy: 'i99' }), description: 'Warmup\n- 10m 75-80% pace\n\n5x\n- 1km 100-105% pace\n- 2m 60-70% LTHR\n\nCooldown\n- 10m', moving_time: 3155, distance: 9020,
      workout_doc: { lthr: 167, threshold_pace: 3.3333, pace_units: 'MINS_KM', duration: 3155, distance: 9020, steps: [
        { warmup: true, duration: 600, _distance: 1550, text: '', pace: { units: '%pace', start: 75, end: 80 }, _pace: { start: 2.5, end: 2.6667 } },
        { reps: 5, text: '5x', duration: 1755, distance: 6900, steps: [
          { distance: 1000, duration: 231, pace: { units: '%pace', start: 100, end: 105 }, _pace: { start: 3.3333, end: 3.5 } },
          { duration: 120, _distance: 380, hr: { units: '%lthr', start: 60, end: 70 }, _hr: { start: 100.2, end: 116.9 } },
        ] },
        { cooldown: true, duration: 600, _distance: 1500 },
      ] } },
    hr: { ...base({ id: 102, date: day(3), time: '07:30', name: 'HR intervals' }), moving_time: 2400, distance: 0,
      workout_doc: { lthr: 167, duration: 2400, steps: [
        { duration: 600, hr: { units: 'bpm', start: 120, end: 135 } },
        { duration: 1200, hr: { units: 'hr_zone', value: 3 }, _hr: { start: 140, end: 152 } },
        { duration: 600, power: { units: '%ftp', start: 50, end: 60 } },
      ] } },
    text: { ...base({ id: 103, date: day(4), name: 'Easy run' }), description: 'Easy 45 min, conversational. HR 130-145', moving_time: 2700, distance: 0, workout_doc: { steps: [] } },
    race: { ...base({ id: 104, date: day(10), name: '10K race', category: 'RACE_A' }), description: null, moving_time: 0, distance: 10000, workout_doc: null },
  };
}
