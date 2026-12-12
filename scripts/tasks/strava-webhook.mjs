// Subscribes KROK's Strava API app to Strava's webhook (one subscription per app), so KROK hears when an athlete removes
// KROK in Strava's settings (firebase/functions/src/strava/deauth.ts). Idempotent; run by deploy.sh after the functions
// are live (Strava calls the callback's GET check while creating the subscription). Never prints the secret or Strava's
// raw answers. Exits 0 with a notice when there is nothing to do or the client id/secret are not set.
import { createHash } from 'node:crypto';

const clientId = process.env.STRAVA_CLIENT_ID ?? '';
const clientSecret = process.env.STRAVA_CLIENT_SECRET ?? '';
const callback = process.env.STRAVA_WEBHOOK_URL ?? '';
const apiBase = (process.env.STRAVA_API_BASE_URL || 'https://www.strava.com/api/v3').replace(/\/+$/, '');

if (!clientId || !clientSecret || !callback) {
  console.log('Strava client id/secret or webhook URL not set; skipping the webhook subscription');
  process.exit(0);
}
// Must match webhookVerifyToken in deauth.ts.
const verifyToken = createHash('sha256').update(`krok-strava-webhook:${clientSecret}`).digest('hex').slice(0, 32);
const url = `${apiBase}/push_subscriptions`;
const auth = new URLSearchParams({ client_id: clientId, client_secret: clientSecret });

/** Strava's error fields only (field and code), never the whole body. */
async function why(res) {
  try {
    const b = await res.json();
    const errs = Array.isArray(b?.errors) ? b.errors.map((e) => `${e?.resource ?? ''}.${e?.field ?? ''}:${e?.code ?? ''}`).join(', ') : '';
    return `HTTP ${res.status}${errs ? ` (${errs})` : ''}`;
  } catch { return `HTTP ${res.status}`; }
}

// Wake the function first: Strava gives the check 2 seconds, and a fresh deploy starts cold.
await fetch(callback, { signal: AbortSignal.timeout(20_000) }).catch(() => undefined);

const list = await fetch(`${url}?${auth}`, { signal: AbortSignal.timeout(20_000) });
if (!list.ok) { console.log(`::warning::could not list Strava webhook subscriptions: ${await why(list)}`); process.exit(1); }
const subs = await list.json();
const existing = Array.isArray(subs) ? subs : [];
if (existing.some((s) => s?.callback_url === callback)) {
  console.log('Strava webhook already subscribed');
  process.exit(0);
}
if (existing.length) {
  // One per app: another callback is subscribed. Not replaced automatically (it may be deliberate).
  console.log('::warning::a different Strava webhook subscription exists for this app; not replaced (docs/STRAVA.md)');
  process.exit(1);
}
const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, callback_url: callback, verify_token: verifyToken });
const made = await fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(30_000) });
if (!made.ok) { console.log(`::warning::could not create the Strava webhook subscription: ${await why(made)}`); process.exit(1); }
const id = (await made.json())?.id;
console.log(`Strava webhook subscribed${typeof id === 'number' ? ` (subscription ${id})` : ''}`);
