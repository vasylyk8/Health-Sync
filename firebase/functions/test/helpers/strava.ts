import { endpointAllowed } from '../../src/strava/client.js';
import {
  CLAIM_STALE_MS, DEFAULT_SETTINGS, type ConnGuard, type ConnStatus, type Delivery, type DeliveryState, type OAuthState, type StravaConnection, type StravaSettings, type StravaStore,
} from '../../src/strava/store.js';

/** In-memory StravaStore with the same guards as FirestoreStravaStore. */
export class MemoryStravaStore implements StravaStore {
  users = new Map<string, { generation: number; deleting: boolean }>();
  conns = new Map<string, StravaConnection>();
  states = new Map<string, OAuthState>();
  deliveries = new Map<string, Map<string, Delivery>>();
  /** Connections of other users counted against the cap. */
  otherConnected = 0;

  addUser(uid: string, generation = 1) { this.users.set(uid, { generation, deleting: false }); }
  private dels(uid: string) { let m = this.deliveries.get(uid); if (!m) this.deliveries.set(uid, (m = new Map())); return m; }
  private ok(g: ConnGuard) {
    const u = this.users.get(g.uid), c = this.conns.get(g.uid);
    return !!u && !u.deleting && u.generation === g.generation && !!c && c.connGen === g.connGen;
  }

  async getConnection(uid: string) { const c = this.conns.get(uid); return c ? structuredClone(c) : null; }
  async countConnected() { return this.conns.size + this.otherConnected; }
  async putState(key: string, s: OAuthState) { this.states.set(key, { ...s }); }
  async takeState(key: string) { const s = this.states.get(key) ?? null; this.states.delete(key); return s; }
  async connect(uid: string, userGen: number, tokens: string, now: number, athleteKey?: string | null) {
    const u = this.users.get(uid);
    if (!u || u.deleting || u.generation !== userGen) return null;
    const prev = this.conns.get(uid);
    const connGen = (prev?.connGen ?? 0) + 1;
    this.conns.set(uid, { provider: 'strava', connGen, tokens, status: 'ok', connectedAt: now, settings: prev?.settings ?? { ...DEFAULT_SETTINGS }, refreshLeaseUntil: 0, updatedAt: now, ...(athleteKey ? { athleteKey } : {}) });
    return { uid, generation: u.generation, connGen };
  }
  async usersForAthlete(athleteKey: string) {
    const found = [...this.conns].filter(([, c]) => c.athleteKey === athleteKey).map(([u]) => u);
    return found.length ? found : [...this.conns].filter(([, c]) => !c.athleteKey).map(([u]) => u);
  }
  async removeIf(uid: string, connGen: number) { if (this.conns.get(uid)?.connGen !== connGen) return false; this.conns.delete(uid); return true; }
  async disconnect(uid: string) { const c = this.conns.get(uid); this.conns.delete(uid); return c?.tokens ?? null; }
  async setSettings(uid: string, s: StravaSettings, now: number) { const c = this.conns.get(uid); if (!c) return false; c.settings = structuredClone(s); c.updatedAt = now; return true; }
  async setStatus(g: ConnGuard, status: ConnStatus) { if (!this.ok(g)) return false; this.conns.get(g.uid)!.status = status; return true; }
  async leaseRefresh(g: ConnGuard, now: number, ms: number) {
    if (!this.ok(g)) return null;
    const c = this.conns.get(g.uid)!;
    if (c.refreshLeaseUntil > now) return null;
    c.refreshLeaseUntil = now + ms;
    return structuredClone(c);
  }
  async saveTokens(g: ConnGuard, tokens: string) { if (!this.ok(g)) return false; const c = this.conns.get(g.uid)!; c.tokens = tokens; c.refreshLeaseUntil = 0; return true; }
  async releaseLease(g: ConnGuard) { if (this.ok(g)) this.conns.get(g.uid)!.refreshLeaseUntil = 0; }
  async getDelivery(uid: string, wid: string) { const d = this.dels(uid).get(wid); return d ? structuredClone(d) : null; }
  async claim(g: ConnGuard, wid: string, now: number, replace?: ReadonlySet<DeliveryState>) {
    if (!this.ok(g)) return null;
    const m = this.dels(g.uid), d = m.get(wid);
    if (d && !(replace && replace.has(d.state))) {
      if (d.state === 'claimed' && now - d.claimedAt > CLAIM_STALE_MS) { Object.assign(d, { state: 'delivery_unknown', reason: 'timeout', updatedAt: now }); }
      return { claimed: false as const, existing: structuredClone(d) };
    }
    m.set(wid, { workoutId: wid, connGen: g.connGen, state: 'claimed', reason: null, claimedAt: now, handedAt: null, updatedAt: now, upload: null, tidyAt: now + 86_400_000 });
    return { claimed: true as const };
  }
  async updateDelivery(g: ConnGuard, wid: string, patch: Partial<Delivery>) {
    const u = this.users.get(g.uid), d = this.dels(g.uid).get(wid);
    if (!u || u.deleting || u.generation !== g.generation || !d) return false;
    Object.assign(d, patch);
    return true;
  }
  async releaseClaim(_g: ConnGuard, wid: string) { const m = this.dels(_g.uid); if (m.get(wid)?.state === 'claimed') m.delete(wid); }
  async recentDeliveries(uid: string, limit: number) { return [...this.dels(uid).values()].sort((a, b) => b.claimedAt - a.claimedAt).slice(0, limit).map((d) => structuredClone(d)); }
  async dueForTidy(now: number, limit: number) {
    const out: { uid: string; delivery: Delivery }[] = [];
    for (const [uid, m] of this.deliveries) for (const d of m.values()) {
      if (typeof d.tidyAt === 'number' && d.tidyAt <= now) out.push({ uid, delivery: structuredClone(d) });
    }
    return out.sort((x, y) => x.delivery.tidyAt! - y.delivery.tidyAt!).slice(0, limit);
  }
  async deleteStates(uid: string) { for (const [k, s] of this.states) if (s.uid === uid) this.states.delete(k); }
}

export interface FakeUpload { id: string; externalId: string; trainer: boolean; bytes: number; checks: number; name: string | null; description: string | null }

/**
 * A fake Strava. Records every request (method + path); refuses anything outside KROK's endpoint allowlist so a test
 * fails if KROK ever calls a read endpoint. Tokens are plain strings it hands out and checks.
 */
export class FakeStrava {
  requests: string[] = [];
  forbidden: string[] = [];
  access = new Set<string>();
  refresh = new Set<string>();
  revoked: string[] = [];
  uploads: FakeUpload[] = [];
  grantScope = 'read,activity:write';
  /** How many status checks an upload needs before it is ready. */
  processingChecks = 0;
  /** What the next upload answer should be. */
  nextUpload: 'ok' | 'duplicate' | 'error' | 'throw' | 'http401' | 'http429' | 'http400' | 'http500' = 'ok';
  refreshFails: null | 'http400' | 'http500' = null;
  revokeAnswer: 200 | 404 | 500 = 200;
  private n = 0;

  issue(): { access_token: string; refresh_token: string; expires_at: number } {
    this.n++;
    const a = `acc-${this.n}`, r = `ref-${this.n}`;
    this.access.add(a); this.refresh.add(r);
    return { access_token: a, refresh_token: r, expires_at: Math.floor(Date.UTC(2027, 0, 1) / 1000) };
  }

  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    this.requests.push(`${method} ${url.pathname}`);
    if (!endpointAllowed(method, url.toString())) { this.forbidden.push(`${method} ${url.pathname}`); return new Response('{}', { status: 404 }); }
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'x-ratelimit-limit': '400,4000', 'x-ratelimit-usage': '10,100' } });
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
    const form = init?.body instanceof URLSearchParams ? init.body : null;
    if (url.pathname === '/oauth/token') {
      if (form?.get('grant_type') === 'authorization_code') return form.get('code') === 'good-code' ? json({ ...this.issue(), scope: this.grantScope, athlete: { id: 42, firstname: 'Never', lastname: 'Kept' } }) : json({ message: 'Bad Request' }, 400);
      if (this.refreshFails === 'http400') return json({ message: 'Bad Request' }, 400);
      if (this.refreshFails === 'http500') return json({}, 500);
      const r = form?.get('refresh_token') ?? '';
      if (!this.refresh.has(r)) return json({ message: 'Bad Request' }, 400);
      this.refresh.delete(r);
      return json(this.issue());
    }
    if (url.pathname === '/oauth/revoke') {
      if (this.revokeAnswer !== 200) return json({}, this.revokeAnswer);
      this.revoked.push(form?.get('token') ?? '');
      return json({});
    }
    if (url.pathname === '/oauth/deauthorize') { this.revoked.push(form?.get('access_token') ?? ''); return json({}); }
    const token = auth.replace(/^Bearer /, '');
    if (!this.access.has(token)) return json({ message: 'Authorization Error' }, 401);
    if (method === 'POST' && url.pathname.endsWith('/uploads')) {
      const fd = init?.body as FormData;
      const mode = this.nextUpload;
      this.nextUpload = 'ok';
      if (mode === 'throw') throw new TypeError('socket hang up');
      if (mode === 'http401') return json({}, 401);
      if (mode === 'http429') return json({}, 429);
      if (mode === 'http400') return json({ message: 'Bad Request' }, 400);
      if (mode === 'http500') return json({}, 500);
      const id = String(9_000_000_000_000_000n + BigInt(this.uploads.length + 1));
      const file = fd.get('file') as Blob;
      this.uploads.push({ id, externalId: String(fd.get('external_id')), trainer: fd.get('trainer') === '1', bytes: file.size, checks: 0, name: fd.get('name') as string | null, description: fd.get('description') as string | null });
      if (mode === 'duplicate') return json({ id_str: id, error: 'x.fit duplicate of activity 123', status: 'There was an error processing your activity.' }, 201);
      if (mode === 'error') return json({ id_str: id, error: 'Invalid file', status: 'There was an error processing your activity.' }, 201);
      return json(this.processingChecks > 0 ? { id_str: id, error: null, status: 'Your activity is still being processed.', activity_id: null }
        : { id_str: id, error: null, status: 'Your activity is ready.', activity_id: 777 }, 201);
    }
    if (method === 'GET' && /\/uploads\/[0-9]+$/.test(url.pathname)) {
      const u = this.uploads.find((x) => url.pathname.endsWith(`/${x.id}`));
      if (!u) return json({}, 404);
      u.checks++;
      if (u.checks < this.processingChecks) return json({ id_str: u.id, error: null, status: 'Your activity is still being processed.', activity_id: null });
      return json({ id_str: u.id, error: null, status: 'Your activity is ready.', activity_id: 777 });
    }
    return json({}, 404);
  }) as typeof fetch;
}
