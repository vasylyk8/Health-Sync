/**
 * Reads Strava's client secret from Secret Manager when first needed (not at deploy time), so the server deploys and
 * runs before the Strava API app exists. Until the secret is stored (scripts/tasks/provision.sh, from the
 * STRAVA_CLIENT_SECRET repository secret) the feature answers "not available".
 */
export const STRAVA_SECRET_NAME = 'strava-client-secret';

let cached: { value: string; at: number } | undefined;
const CACHE_MS = 10 * 60_000;

export async function readStravaSecret(projectId: string, token: () => Promise<string | null | undefined>, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<string | null> {
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  const t = await token();
  if (!t || !projectId) return null;
  const res = await fetchImpl(`https://secretmanager.googleapis.com/v1/projects/${projectId}/secrets/${STRAVA_SECRET_NAME}/versions/latest:access`, {
    headers: { Authorization: `Bearer ${t}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const body = await res.json() as { payload?: { data?: string } };
  const value = body.payload?.data ? Buffer.from(body.payload.data, 'base64').toString('utf8').trim() : '';
  if (!value) return null;
  cached = { value, at: now };
  return value;
}

export const resetStravaSecretCache = () => { cached = undefined; };
