import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { IntervalsClient } from '../../src/intervals/client.js';
import {
  SCOPE,
  SCOPE_WITH_WELLNESS,
  intervalsStatus,
  setIntervalsWellness,
  startIntervalsConnect,
} from '../../src/intervals/connect.js';
import { DEFAULT_WELLNESS } from '../../src/intervals/store.js';
import {
  buildWellnessPayload,
  parseWellnessSettings,
  syncIntervalsWellness,
} from '../../src/intervals/wellness.js';
import { MemoryIntervalsStore } from '../helpers/intervals.js';
import { MemoryPlanStore } from '../helpers/finalsurge.js';
import type { Crypter } from '../../src/finalsurge/crypto.js';

function fakeCrypter(): Crypter {
  return {
    encrypt: async (uid, plain) => `enc:${uid}:${plain}`,
    decrypt: async (uid, ct) => {
      const p = `enc:${uid}:`;
      if (!ct.startsWith(p)) throw Object.assign(new Error('bad'), { name: 'CryptoError' });
      return ct.slice(p.length);
    },
  };
}

describe('intervals daily wellness export', () => {
  it('builds wellness payload with strict SDNN->hrvSDNN mapping, rounding, bounds, and no nulls', () => {
    // All off by default -> null
    assert.equal(buildWellnessPayload({ restingHr: 52, hrv: 64.25, spo2Avg: 98.4 }, DEFAULT_WELLNESS), null);

    // Only enabled metrics sent; SDNN goes to hrvSDNN (never hrv)
    const p1 = buildWellnessPayload(
      { restingHr: 51.6, hrv: 64.26, spo2Avg: 98.34, bloodGlucose: 95 },
      { restingHr: true, hrv: true, spo2: false },
    );
    assert.deepEqual(p1, { restingHR: 52, hrvSDNN: 64.3 });
    assert.equal('hrv' in (p1 ?? {}), false);
    assert.equal('spO2' in (p1 ?? {}), false);

    // Out-of-bounds values are ignored
    assert.equal(
      buildWellnessPayload({ restingHr: 10, hrv: 900, spo2Avg: 120 }, { restingHr: true, hrv: true, spo2: true }),
      null,
    );

    // SpO2 enabled
    assert.deepEqual(
      buildWellnessPayload({ spo2Avg: 97.64 }, { restingHr: false, hrv: false, spo2: true }),
      { spO2: 97.6 },
    );
  });

  it('validates wellness settings strictly', () => {
    assert.deepEqual(parseWellnessSettings({}), { restingHr: false, hrv: false, spo2: false });
    assert.deepEqual(parseWellnessSettings({ restingHr: true, spo2: true }), { restingHr: true, hrv: false, spo2: true });
    assert.throws(() => parseWellnessSettings({ restingHr: 'yes' }));
    assert.throws(() => parseWellnessSettings(null));
  });

  it('requests WELLNESS:WRITE only when wellnessOffered is true', async () => {
    const fs = new MemoryPlanStore();
    fs.addUser('u1');
    const store = new MemoryIntervalsStore(fs);
    const config = { clientId: 'cid', clientSecret: 'sec', redirectUri: 'https://krok.app/cb' };

    const sOff = await startIntervalsConnect({ store, config, hit: async () => true }, 'u1', true, false);
    assert.equal(new URL(sOff.authorizeUrl).searchParams.get('scope'), SCOPE);

    const sOn = await startIntervalsConnect({ store, config, hit: async () => true }, 'u1', true, true);
    assert.equal(new URL(sOn.authorizeUrl).searchParams.get('scope'), SCOPE_WITH_WELLNESS);
  });

  it('syncs enabled daily wellness once per unchanged day, re-sends on update, and respects flag & scope', async () => {
    const fs = new MemoryPlanStore();
    fs.addUser('u1');
    const store = new MemoryIntervalsStore(fs);
    const crypter = fakeCrypter();
    const now = Date.parse('2026-12-15T12:00:00Z');
    const tok = await crypter.encrypt('u1', 'tok-1');
    await store.connect('u1', { token: tok, athleteId: 'i123', scope: ['CALENDAR:READ', 'ACTIVITY:WRITE', 'WELLNESS:WRITE'] }, now);

    const puts: { url: string; body: Record<string, unknown> }[] = [];
    const client = new IntervalsClient(async (input, init) => {
      puts.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response('{}', { status: 200 });
    });

    // Status defaults all wellness toggles to off
    const st0 = await intervalsStatus(store, 'u1', true, true);
    assert.equal(st0.wellnessOffered, true);
    assert.equal(st0.canSendWellness, true);
    assert.deepEqual(st0.wellness, { restingHr: false, hrv: false, spo2: false });

    // All off -> skipped, nothing sent
    const r0 = await syncIntervalsWellness(
      { store, crypter, client, readRecentDaily: async () => [{ day: '2026-12-15', m: { restingHr: 52, hrv: 65, spo2Avg: 98 } }], now: () => now },
      'u1',
      true,
    );
    assert.equal(r0.outcome, 'skipped');
    assert.equal(puts.length, 0);

    // Turn on restingHr + hrv -> queues sync and sends
    const enqueued: string[] = [];
    await setIntervalsWellness(
      { store, enqueueSync: async (u) => { enqueued.push(u); }, now: () => now },
      'u1',
      { restingHr: true, hrv: true, spo2: false },
      true,
    );
    assert.deepEqual(enqueued, ['u1']);

    const rows = [
      { day: '2026-12-14', m: { restingHr: 53, hrv: 61.4, spo2Avg: 97.5 } },
      { day: '2026-12-15', m: { restingHr: 51, hrv: 68.2, spo2Avg: 98.1 } },
    ];
    const r1 = await syncIntervalsWellness(
      { store, crypter, client, readRecentDaily: async () => rows, now: () => now },
      'u1',
      true,
    );
    assert.equal(r1.outcome, 'ok');
    assert.equal(r1.sent, 2);
    assert.equal(puts.length, 2);
    assert.equal(puts[0]!.url, 'https://intervals.icu/api/v1/athlete/0/wellness/2026-12-14?localDate=2026-12-15');
    assert.deepEqual(puts[0]!.body, { restingHR: 53, hrvSDNN: 61.4 });
    assert.deepEqual(puts[1]!.body, { restingHR: 51, hrvSDNN: 68.2 });

    // Re-running with same values sends 0 (idempotent hash)
    const r2 = await syncIntervalsWellness(
      { store, crypter, client, readRecentDaily: async () => rows, now: () => now + 60_000 },
      'u1',
      true,
    );
    assert.equal(r2.outcome, 'ok');
    assert.equal(r2.sent, 0);
    assert.equal(puts.length, 2);

    // Updating 2026-12-15 restingHr re-sends only that day
    const updatedRows = [
      rows[0]!,
      { day: '2026-12-15', m: { restingHr: 50, hrv: 68.2, spo2Avg: 98.1 } },
    ];
    const r3 = await syncIntervalsWellness(
      { store, crypter, client, readRecentDaily: async () => updatedRows, now: () => now + 120_000 },
      'u1',
      true,
    );
    assert.equal(r3.outcome, 'ok');
    assert.equal(r3.sent, 1);
    assert.equal(puts.length, 3);
    assert.deepEqual(puts[2]!.body, { restingHR: 50, hrvSDNN: 68.2 });

    // Flag off -> skipped
    const rOff = await syncIntervalsWellness(
      { store, crypter, client, readRecentDaily: async () => updatedRows, now: () => now + 180_000 },
      'u1',
      false,
    );
    assert.equal(rOff.outcome, 'skipped');
  });

  it('marks reconnect on 401 and 403 during wellness PUT', async () => {
    const fs = new MemoryPlanStore();
    fs.addUser('u2');
    const store = new MemoryIntervalsStore(fs);
    const crypter = fakeCrypter();
    const now = Date.parse('2026-12-15T12:00:00Z');
    const tok = await crypter.encrypt('u2', 'tok-2');
    await store.connect('u2', { token: tok, athleteId: 'i999', scope: ['WELLNESS:WRITE'] }, now);
    await store.setWellnessSettings('u2', { restingHr: true, hrv: false, spo2: false });

    const client401 = new IntervalsClient(async () => new Response('unauthorized', { status: 401 }));
    const res401 = await syncIntervalsWellness(
      { store, crypter, client: client401, readRecentDaily: async () => [{ day: '2026-12-15', m: { restingHr: 55 } }], now: () => now },
      'u2',
      true,
    );
    assert.equal(res401.outcome, 'reconnect');
    assert.equal((await store.getConnection('u2'))?.status, 'reconnect');

    // Reconnect and test 403 forbidden -> also marks reconnect
    await store.connect('u2', { token: tok, athleteId: 'i999', scope: ['WELLNESS:WRITE'] }, now + 1000);
    await store.setWellnessSettings('u2', { restingHr: true, hrv: false, spo2: false });
    const client403 = new IntervalsClient(async () => new Response('forbidden', { status: 403 }));
    const res403 = await syncIntervalsWellness(
      { store, crypter, client: client403, readRecentDaily: async () => [{ day: '2026-12-15', m: { restingHr: 55 } }], now: () => now + 1000 },
      'u2',
      true,
    );
    assert.equal(res403.outcome, 'reconnect');
    assert.equal((await store.getConnection('u2'))?.status, 'reconnect');
    assert.equal((await store.getConnection('u2'))?.errorCode, 'forbidden');
  });

  it('resolves athlete local timezone for morning UTC+ users and rejects setIntervalsWellness when flag is off or disconnected', async () => {
    const fs = new MemoryPlanStore();
    fs.addUser('u3');
    const store = new MemoryIntervalsStore(fs);
    const crypter = fakeCrypter();
    // 2026-12-15T22:30:00Z is already 2026-12-16 07:30 in Asia/Tokyo
    const now = Date.parse('2026-12-15T22:30:00Z');

    await assert.rejects(() => setIntervalsWellness({ store }, 'u3', { restingHr: true }, false));
    await assert.rejects(() => setIntervalsWellness({ store }, 'u3', { restingHr: true }, true));

    const tok = await crypter.encrypt('u3', 'tok-3');
    await store.connect('u3', { token: tok, athleteId: 'i333', scope: ['WELLNESS:WRITE'] }, now);
    await store.setWellnessSettings('u3', { restingHr: true, hrv: false, spo2: false });

    const seenArgs: { fromDay: string; toDay: string; tz: string }[] = [];
    const seenUrls: string[] = [];
    const client = new IntervalsClient(async (input) => {
      seenUrls.push(String(input));
      return new Response('{}', { status: 200 });
    });

    const out = await syncIntervalsWellness(
      {
        store,
        crypter,
        client,
        getUserTz: async () => 'Asia/Tokyo',
        readRecentDaily: async (_u, fromDay, toDay, tz) => {
          seenArgs.push({ fromDay, toDay, tz });
          return [{ day: '2026-12-16', m: { restingHr: 49 } }];
        },
        now: () => now,
      },
      'u3',
      true,
    );
    assert.equal(out.outcome, 'ok');
    assert.equal(out.sent, 1);
    assert.deepEqual(seenArgs, [{ fromDay: '2026-12-14', toDay: '2026-12-16', tz: 'Asia/Tokyo' }]);
    assert.equal(seenUrls[0], 'https://intervals.icu/api/v1/athlete/0/wellness/2026-12-16?localDate=2026-12-16');
  });
});
