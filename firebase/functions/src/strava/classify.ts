/**
 * Which recorder wrote a workout to Apple Health, for the Strava push (docs/STRAVA.md). The rules live in
 * shared/strava-sources.json so the phone (ios/HealthSync/Strava/StravaRules.swift) applies exactly the same ones; both are tested
 * against the cases in that file.
 *
 *   stravaOrigin  Strava's own write-back to Apple Health: never pushed (it would go back to Strava).
 *   manualEntry   typed into Health (no recording): never pushed.
 *   appleNative   Apple's Workout app or Fitness+: Strava imports these itself; skipped while the user's skip toggle is on.
 *   thirdParty    any other app: pushed.
 *   unknown       no bundle id, or an Apple source the rules do not know: held during the pilot.
 */
import rulesJson from '../generated/strava-sources.json' with { type: 'json' };

export type SourceClass = 'stravaOrigin' | 'manualEntry' | 'appleNative' | 'thirdParty' | 'unknown';

interface Rules {
  stravaOrigin: { bundlePrefixes: string[] };
  manualEntry: { bundleExact: string[]; metadataTrue: string[] };
  appleNative: { bundlePrefixes: string[] };
  unknownApplePrefix: string;
}

export const SOURCE_RULES: Rules = (rulesJson as unknown as { rules: Rules }).rules;

const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

export function classifySource(bid: string | null | undefined, metadata: Record<string, unknown> | null | undefined, rules: Rules = SOURCE_RULES): SourceClass {
  const id = typeof bid === 'string' ? bid : '';
  const md = metadata ?? {};
  if (id && rules.stravaOrigin.bundlePrefixes.some((p) => id.startsWith(p))) return 'stravaOrigin';
  if (rules.manualEntry.bundleExact.includes(id) || rules.manualEntry.metadataTrue.some((k) => truthy(md[k]))) return 'manualEntry';
  if (!id) return 'unknown';
  if (rules.appleNative.bundlePrefixes.some((p) => id.startsWith(p))) return 'appleNative';
  if (id.startsWith(rules.unknownApplePrefix)) return 'unknown';
  return 'thirdParty';
}
