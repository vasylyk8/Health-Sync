import type { Crypter } from '../../src/finalsurge/crypto.js';
import type { FinalSurgeConnection, PlanStore, PlannedWorkoutDoc, SyncGuard } from '../../src/finalsurge/store.js';
import { providerOf, type PlanProvider } from '../../src/plans/source.js';

/** Reversible stand-in for Cloud KMS that still binds each ciphertext to its user. */
export class FakeCrypter implements Crypter {
  decrypts = 0;
  async encrypt(uid: string, plaintext: string) { return Buffer.from(`${uid}|${plaintext}`).toString('base64'); }
  async decrypt(uid: string, ciphertext: string) {
    this.decrypts++;
    const s = Buffer.from(ciphertext, 'base64').toString();
    if (!s.startsWith(`${uid}|`)) throw Object.assign(new Error('wrong user'), { name: 'CryptoError' });
    return s.slice(uid.length + 1);
  }
}

/** In-memory PlanStore with the same guards as FirestorePlanStore. */
export class MemoryPlanStore implements PlanStore {
  users = new Map<string, { generation: number; deleting: boolean }>();
  conns = new Map<string, FinalSurgeConnection>();
  plans = new Map<string, Map<string, PlannedWorkoutDoc>>();
  /** Runs before each guarded write: lets a test change the world mid-sync. */
  beforeWrite?: () => void;

  addUser(uid: string, generation = 1) { this.users.set(uid, { generation, deleting: false }); }
  /** Mirrors deleteProviderPlans: one service's plans go, the others stay. */
  deleteProvider(uid: string, provider: PlanProvider) {
    const m = this.plans.get(uid);
    if (m) for (const [k, d] of m) if (providerOf(d) === provider) m.delete(k);
  }
  private planMap(uid: string) { let m = this.plans.get(uid); if (!m) this.plans.set(uid, (m = new Map())); return m; }
  private ok(g: SyncGuard) {
    const u = this.users.get(g.uid), c = this.conns.get(g.uid);
    return !!u && !u.deleting && u.generation === g.generation && !!c && c.connVersion === g.connVersion;
  }

  async getConnection(uid: string) { const c = this.conns.get(uid); return c ? structuredClone(c) : null; }
  async connect(uid: string, init: { login: string; session: string | null; shareWithAI: boolean }, now: number) {
    const u = this.users.get(uid);
    if (!u || u.deleting) return null;
    const connVersion = (this.conns.get(uid)?.connVersion ?? 0) + 1;
    this.conns.set(uid, { provider: 'finalsurge', connVersion, login: init.login, session: init.session, status: 'syncing', errorCode: null, shareWithAI: init.shareWithAI,
      connectedAt: now, lastSyncAt: null, lastAttemptAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0, planned: 0 });
    this.deleteProvider(uid, 'finalsurge');
    return { guard: { uid, generation: u.generation, connVersion } };
  }
  async disconnect(uid: string) { this.conns.delete(uid); this.deleteProvider(uid, 'finalsurge'); }
  async setShare(uid: string, on: boolean) { const c = this.conns.get(uid); if (!c) return false; c.shareWithAI = on; return true; }
  async lease(uid: string, now: number, ms: number) {
    const u = this.users.get(uid), c = this.conns.get(uid);
    if (!u || u.deleting || !c || c.leaseUntil > now) return null;
    c.leaseUntil = now + ms;
    return { guard: { uid, generation: u.generation, connVersion: c.connVersion }, conn: structuredClone(c) };
  }
  async update(g: SyncGuard, patch: Partial<FinalSurgeConnection>) {
    this.beforeWrite?.();
    if (!this.ok(g)) return false;
    Object.assign(this.conns.get(g.uid)!, patch);
    return true;
  }
  async listPlanned(uid: string, start?: string, end?: string) {
    return [...this.planMap(uid).values()].filter((d) => (!start || d.date >= start) && (!end || d.date <= end)).map((d) => structuredClone(d));
  }
  async writePlanned(g: SyncGuard, upserts: PlannedWorkoutDoc[], deletes: string[]) {
    this.beforeWrite?.();
    if (!this.ok(g)) return false;
    const m = this.planMap(g.uid);
    for (const u of upserts) m.set(u.key, structuredClone(u));
    for (const d of deletes) m.delete(d);
    return true;
  }
  async dueConnections(now: number, limit: number) {
    return [...this.conns.entries()].filter(([, c]) => c.notBefore <= now && c.status !== 'reconnect' && c.leaseUntil <= now).map(([uid]) => uid).slice(0, limit);
  }
}

export interface FakeWorkout { key: string; date: string; title: string; steps?: unknown }

/**
 * A fake Final Surge web API. Only the parts KROK uses. `calls` records each request path (never the password).
 */
export class FakeFinalSurge {
  password = 'right-password';
  workouts: FakeWorkout[] = [];
  calls: string[] = [];
  /** Next responses to force, by path ('/login', '/WorkoutList', '/WorkoutBuilderGet'). */
  failNext = new Map<string, { status: number; headers?: Record<string, string>; body?: string }>();
  expireToken = false;
  tokenSerial = 0;
  validTokens = new Set<string>();
  listShape: 'wrapped' | 'bare' = 'wrapped';
  /** Extra raw list rows (e.g. ones without a key or date) appended to every listing. */
  extraRows: unknown[] = [];

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api/, '');
    this.calls.push(path);
    const forced = this.failNext.get(path);
    if (forced) { this.failNext.delete(path); return new Response(forced.body ?? '{}', { status: forced.status, headers: forced.headers }); }
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === '/login') {
      const body = JSON.parse(String(init?.body)) as { email: string; password: string };
      if (body.password !== this.password) return json({ success: false, message: 'Invalid login' });
      const token = `tok-${++this.tokenSerial}`;
      this.validTokens.add(token);
      return json({ success: true, data: { token, user_key: 'U123' } });
    }
    const auth = (init?.headers as Record<string, string>)?.Authorization?.replace('Bearer ', '') ?? '';
    if (this.expireToken) { this.validTokens.clear(); this.expireToken = false; }
    if (!this.validTokens.has(auth)) return new Response('{}', { status: 401 });
    if (path === '/WorkoutList') {
      const s = url.searchParams.get('startdate')!, e = url.searchParams.get('enddate')!;
      const rows = this.workouts.filter((w) => w.date >= s && w.date <= e).map((w) => ({ WorkoutKey: w.key, WorkoutDay: `${w.date}T00:00:00`, Name: w.title, Description: 'Coach note', MapURL: `https://maps.example/${this.calls.length}?sig=x` } as unknown)).concat(this.extraRows);
      return json(this.listShape === 'wrapped' ? { success: true, data: rows } : rows);
    }
    if (path === '/WorkoutBuilderGet') {
      const w = this.workouts.find((x) => x.key === url.searchParams.get('workout_key'));
      return json(w?.steps ? { success: true, call_id: `c${this.calls.length}`, data: w.steps } : { success: true, call_id: `c${this.calls.length}`, server_time: 'now', data: null });
    }
    return new Response('{}', { status: 404 });
  };
}
