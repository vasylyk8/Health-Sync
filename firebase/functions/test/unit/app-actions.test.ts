import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTIONS, BUILT_SERVICES, ENUM_EVENTS, SCREENS, SERVICES, SESSION_LENGTHS, SYNC_TRIGGERS, TRY_ASKING } from '../../src/analytics/contract.js';

/** The app compiles only on GitHub's Macs: check here that every name it sends is on the server's list, or it is refused. */
const ios = join(__dirname, '../../../../ios/HealthSync');
const swift = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? swift(p) : f.endsWith('.swift') ? [readFileSync(p, 'utf8')] : [];
}).flat();
const source = swift(ios).join('\n');
const ASSISTANT_IDS = [...source.matchAll(/AIProvider\(\s*id: "([a-z]+)"/g)].map((m) => m[1]!);
const expand = (name: string) => name.includes('\\(') ? ASSISTANT_IDS.map((id) => name.replace(/\\\([^)]*\)/, id)) : [name];

describe('names the iPhone app sends', () => {
  it('finds the assistants', () => expect(ASSISTANT_IDS.sort()).toEqual(['antigravity', 'chatgpt', 'claude', 'claudecode', 'codex', 'cursor', 'devagent', 'gemini', 'geminicli', 'grok', 'hermes', 'manus', 'muse', 'notion', 'openclaw', 'perplexity']));

  it('every reportAction name is an allowed action', () => {
    const names = [...source.matchAll(/reportAction\("([^"]+)"\)/g), ...source.matchAll(/reportAction\(on \? "([^"]+)" : "([^"]+)"\)/g)]
      .flatMap((m) => m.slice(1)).flatMap(expand);
    expect(names.length).toBeGreaterThan(25);
    expect(names.filter((n) => !(ACTIONS as readonly string[]).includes(n))).toEqual([]);
  });

  it('every reportScreen name is an allowed screen', () => {
    const names = [...source.matchAll(/reportScreen\("([^"]+)"\)/g)].map((m) => m[1]!);
    expect(names).toEqual(expect.arrayContaining(['setup_consent', 'setup_steps', 'setup_connected']));
    expect(names.filter((n) => !(SCREENS as readonly string[]).includes(n))).toEqual([]);
  });

  it('sync triggers and session lengths match', () => {
    const triggers = [...source.matchAll(/syncNow\(trigger: "([^"]+)"\)/g)].map((m) => m[1]!);
    expect(new Set(triggers)).toEqual(new Set(['open', 'pull', 'category', 'background']));
    for (const t of [...triggers, 'other']) expect(SYNC_TRIGGERS).toContain(t);
    const lengths = [...source.matchAll(/"(under_10s|10s_1m|1m_5m|5m_plus)"/g)].map((m) => m[1]!);
    expect(new Set(lengths)).toEqual(new Set(SESSION_LENGTHS));
    expect(ENUM_EVENTS.action_tapped?.field).toBe('action');
  });

  it('the Connections screen lists the same services as the server', () => {
    const catalog = readFileSync(join(ios, 'Support/ServiceCatalog.swift'), 'utf8');
    const ids = [...catalog.matchAll(/Service\(id: "([a-z0-9_]+)"/g)].map((m) => m[1]!);
    expect(ids).toEqual([...SERVICES]);
    const built = [...catalog.matchAll(/Service\(id: "([a-z0-9_]+)"[^\n]*sheet: \./g)].map((m) => m[1]!);
    expect(new Set(built)).toEqual(new Set(BUILT_SERVICES));
    for (const s of SERVICES) expect(ACTIONS).toContain(`request_${s}`);
    for (const s of BUILT_SERVICES) expect(ACTIONS).toContain(`connection_${s}`);
  });

  it('every built service and AI has the same connecting funnel', () => {
    for (const id of [...BUILT_SERVICES, ...ASSISTANT_IDS]) {
      expect(ACTIONS).toContain(`started_${id}`);
      expect(ACTIONS).toContain(`connected_${id}`);
    }
    expect(source).toContain('reportAction("started_" + id)');
    expect(source).toContain('reportAction("connected_" + id)');
    for (const id of BUILT_SERVICES) expect(source).toContain(`reportStarted("${id}")`);
    expect(source).toContain('reportStarted(p.id)');
  });

  it('Try asking question ids match shared/try-asking.json', () => {
    const lib = JSON.parse(readFileSync(join(__dirname, '../../../../shared/try-asking.json'), 'utf8')) as { moments: { recentWorkout: { id: string } }; questions: { id: string }[] };
    expect(new Set([lib.moments.recentWorkout.id, ...lib.questions.map((q) => q.id)])).toEqual(new Set(TRY_ASKING));
    for (const q of TRY_ASKING) expect(ACTIONS).toContain(`ask_${q}`);
    expect(source).toContain('reportAction("ask_" + ');
  });
});
