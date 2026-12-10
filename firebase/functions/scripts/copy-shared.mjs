// Copies shared files (coverage matrix, Strava source and sport rules) into the functions source so they ship with the deploy.
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync(new URL('../src/generated/', import.meta.url), { recursive: true });
for (const name of ['coverage.json', 'strava-sources.json', 'strava-sports.json']) {
  copyFileSync(new URL(`../../../shared/${name}`, import.meta.url), new URL(`../src/generated/${name}`, import.meta.url));
}
