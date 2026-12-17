import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../../../');
const pluginDir = resolve(root, 'plugins/antigravity/krok');
const BANNED_TERMS = ['glucose', 'insulin', 'lab result', 'gmail', 'secret'];

describe('Antigravity plugin bundle', () => {
  it('contains only the expected plugin bundle files', () => {
    expect(readdirSync(pluginDir).sort()).toEqual(['README.md', 'assets', 'mcp_config.json', 'plugin.json']);
    expect(readdirSync(resolve(pluginDir, 'assets')).sort()).toEqual(['logo.png']);
  });

  it('matches the Antigravity plugin schema and server version', () => {
    const manifest = JSON.parse(readFileSync(resolve(pluginDir, 'plugin.json'), 'utf8')) as Record<string, unknown>;
    const serverSource = readFileSync(resolve(root, 'firebase/functions/src/mcp/server.ts'), 'utf8');
    const serverVersion = serverSource.match(/name:\s*'krok',\s*version:\s*'([^']+)'/)?.[1];
    expect(serverVersion).toBeTruthy();

    expect(manifest.$schema).toBe('https://antigravity.google/schemas/v1/plugin.json');
    expect(manifest.name).toBe('krok');
    expect(String(manifest.name)).toMatch(/^[a-z0-9-]+$/);
    expect(manifest.displayName).toBe('KROK');
    expect(String(manifest.displayName)).not.toMatch(/plugin|mcp|antigravity|google/i);
    expect(manifest.version).toBe(serverVersion);

    const description = String(manifest.description ?? '');
    expect(description.length).toBeGreaterThanOrEqual(120);
    expect(description.length).toBeLessThanOrEqual(160);

    expect(manifest.logo).toBe('assets/logo.png');
    expect(Array.isArray(manifest.suggestedPrompts)).toBe(true);
    expect(manifest.suggestedPrompts).toHaveLength(3);
    expect((manifest.suggestedPrompts as string[]).every((p) => typeof p === 'string' && p.length > 0)).toBe(true);

    expect(manifest.author).toEqual({ name: '2ndOp Inc', url: 'https://krok-1d60a.web.app' });
    expect(manifest.homepage).toBe('https://krok-1d60a.web.app/setup');
    expect(manifest.repository).toBe('https://github.com/vasylyk8/Health-Sync');
    expect(manifest.license).toBe('Proprietary');
    expect(Array.isArray(manifest.keywords)).toBe(true);
    expect(manifest.keywords).toHaveLength(10);
    expect((manifest.keywords as string[]).every((k) => typeof k === 'string' && k === k.toLowerCase())).toBe(true);
  });

  it('configures the production remote MCP server without secrets or variables', () => {
    const config = JSON.parse(readFileSync(resolve(pluginDir, 'mcp_config.json'), 'utf8')) as Record<string, unknown>;
    expect(config).toEqual({
      mcpServers: {
        health: {
          url: 'https://krok-1d60a.firebaseapp.com/mcp',
        },
      },
    });
  });

  it('uses a square PNG logo matching the hosting app icon', () => {
    const pluginLogo = readFileSync(resolve(pluginDir, 'assets/logo.png'));
    const hostingIcon = readFileSync(resolve(root, 'firebase/hosting/icon.png'));
    expect(pluginLogo.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    const width = pluginLogo.readUInt32BE(16);
    const height = pluginLogo.readUInt32BE(20);
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(128);
    expect(pluginLogo.equals(hostingIcon)).toBe(true);
  });

  it('keeps public plugin docs and submission draft free of banned terms and personal emails', () => {
    const docs = [
      readFileSync(resolve(pluginDir, 'README.md'), 'utf8'),
      readFileSync(resolve(root, 'docs/submission/ANTIGRAVITY_MARKETPLACE_DRAFT.md'), 'utf8'),
    ];
    for (const content of docs) {
      for (const term of BANNED_TERMS) {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        expect(content).not.toMatch(new RegExp(`\\b${escaped}\\b`, 'i'));
      }
      const emails = [...new Set(content.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [])];
      expect(emails).toEqual(['support@2ndopinions.ai']);
    }
  });
});
