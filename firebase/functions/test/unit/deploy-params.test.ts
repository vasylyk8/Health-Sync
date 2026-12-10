import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// A Firebase parameter with no value in functions/.env makes the non-interactive deploy fail after merge
// ("no value for the following environment variables"), even when the source gives a default. The deploy writes that
// file in scripts/tasks/deploy.sh, so every parameter the functions declare must be written there. This test fails the
// pull request in seconds instead of the deploy after merge (7 and 10 Dec 2026).
const ROOT = join(import.meta.dirname, '../../../..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

function declared(kinds: string): Set<string> {
  const names = new Set<string>();
  const pattern = new RegExp(`\\bdefine(?:${kinds})\\(\\s*['"]([A-Za-z0-9_]+)['"]`, 'g');
  for (const file of sources(join(ROOT, 'firebase/functions/src'))) {
    for (const match of readFileSync(file, 'utf8').matchAll(pattern)) names.add(match[1]!);
  }
  return names;
}

function writtenByDeploy(): Set<string> {
  const script = readFileSync(join(ROOT, 'scripts/tasks/deploy.sh'), 'utf8');
  const block = /cat > \.env\.\$P <<ENV\n([\s\S]*?)\nENV\n/.exec(script);
  if (!block) throw new Error('deploy.sh no longer writes functions/.env.$P with a heredoc; update this test');
  return new Set(block[1]!.split('\n').map((line) => line.split('=')[0]!.trim()).filter(Boolean));
}

describe('deploy parameters', () => {
  it('finds the parameters the functions declare', () => {
    expect(declared('String|Boolean|Int|Float|List').size).toBeGreaterThan(10);
  });

  it('deploy.sh writes a value for every parameter', () => {
    const env = writtenByDeploy();
    const missing = [...declared('String|Boolean|Int|Float|List')].filter((name) => !env.has(name));
    expect(missing, 'add these to the .env block in scripts/tasks/deploy.sh').toEqual([]);
  });

  it('never writes a Secret Manager secret into .env', () => {
    const env = writtenByDeploy();
    const leaked = [...declared('Secret|JsonSecret')].filter((name) => env.has(name));
    expect(leaked).toEqual([]);
  });
});
