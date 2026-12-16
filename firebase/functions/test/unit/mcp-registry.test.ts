import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../../../');
const SERVER_JSON = JSON.parse(readFileSync(join(ROOT, 'server.json'), 'utf8')) as {
  $schema?: string;
  name?: string;
  title?: string;
  description?: string;
  version?: string;
  websiteUrl?: string;
  repository?: { url?: string; source?: string };
  icons?: Array<{ src?: string; mimeType?: string; sizes?: string[] }>;
  remotes?: Array<{ type?: string; url?: string }>;
};
const GLAMA_JSON = JSON.parse(readFileSync(join(ROOT, 'glama.json'), 'utf8')) as {
  $schema?: string;
  maintainers?: string[];
};

describe('MCP registry manifests', () => {
  it('server.json matches the 2025-12-11 schema and live MCP server configuration', () => {
    expect(SERVER_JSON.$schema).toBe('https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
    expect(SERVER_JSON.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(SERVER_JSON.name!.length).toBeGreaterThanOrEqual(3);
    expect(SERVER_JSON.name!.length).toBeLessThanOrEqual(200);
    expect(SERVER_JSON.name).toBe('io.github.vasylyk8/krok');

    expect(SERVER_JSON.title).toBeDefined();
    expect(SERVER_JSON.title!.length).toBeGreaterThanOrEqual(1);
    expect(SERVER_JSON.title!.length).toBeLessThanOrEqual(100);

    expect(SERVER_JSON.description).toBeDefined();
    expect(SERVER_JSON.description!.length).toBeGreaterThanOrEqual(1);
    expect(SERVER_JSON.description!.length).toBeLessThanOrEqual(100);

    // Must match the McpServer version declared in src/mcp/server.ts.
    const serverTs = readFileSync(join(ROOT, 'firebase/functions/src/mcp/server.ts'), 'utf8');
    const match = /new McpServer\(\{\s*name:\s*'krok',\s*version:\s*'([^']+)'/.exec(serverTs);
    expect(match?.[1]).toBeDefined();
    expect(SERVER_JSON.version).toBe(match?.[1]);

    expect(SERVER_JSON.websiteUrl).toBe('https://krok-1d60a.web.app/setup');
    expect(SERVER_JSON.repository).toEqual({
      url: 'https://github.com/vasylyk8/Health-Sync',
      source: 'github',
    });

    expect(SERVER_JSON.icons?.length).toBeGreaterThan(0);
    for (const icon of SERVER_JSON.icons ?? []) {
      expect(icon.src).toMatch(/^https:\/\//);
      expect(icon.src!.length).toBeLessThanOrEqual(255);
      if (icon.mimeType) {
        expect(['image/png', 'image/jpeg', 'image/jpg', 'image/svg+xml', 'image/webp']).toContain(icon.mimeType);
      }
      for (const size of icon.sizes ?? []) {
        expect(size).toMatch(/^(\d+x\d+|any)$/);
      }
    }

    expect(SERVER_JSON.remotes).toEqual([
      {
        type: 'streamable-http',
        url: 'https://krok-1d60a.firebaseapp.com/mcp',
      },
    ]);

    const raw = JSON.stringify(SERVER_JSON).toLowerCase();
    for (const banned of ['glucose', 'insulin', 'lab', 'diagnose', 'gmail', 'secret']) {
      expect(raw).not.toContain(banned);
    }
  });

  it('glama.json declares valid schema and maintainers', () => {
    expect(GLAMA_JSON.$schema).toBe('https://glama.ai/mcp/schemas/server.json');
    expect(Array.isArray(GLAMA_JSON.maintainers)).toBe(true);
    expect(GLAMA_JSON.maintainers).toContain('vasylyk8');
  });

  it('draft registry copy uses only support@2ndopinions.ai and avoids prohibited terms', () => {
    const draft = readFileSync(join(ROOT, 'docs/submission/MCP_REGISTRIES_DRAFT.md'), 'utf8');
    const combined = `${JSON.stringify(SERVER_JSON)}\n${JSON.stringify(GLAMA_JSON)}\n${draft}`;
    const emails = combined.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
    expect(emails.length).toBeGreaterThan(0);
    for (const email of emails) {
      expect(email.toLowerCase()).toBe('support@2ndopinions.ai');
    }

    const lowerDraft = draft.toLowerCase();
    for (const banned of ['glucose', 'insulin', 'lab result', 'gmail', 'secret']) {
      expect(lowerDraft).not.toContain(banned);
    }
  });
});
