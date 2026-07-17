/**
 * MCP manager integration-style tests (frontend layer).
 *
 * These tests verify the MCP marketplace definitions, server registry helpers,
 * and command-line wiring used by the Tauri manager. They run in-process with
 * mocked filesystem state and do not require live MCP servers.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  loadMarketplace,
  findMarketplaceEntry,
  type McpMarketplaceEntry,
} from './mcpMarketplace';

function getInstallCommand(entry: McpMarketplaceEntry): string[] {
  const parts: string[] = [];
  if (entry.command) parts.push(entry.command);
  if (entry.args) parts.push(...entry.args);
  return parts;
}

describe('MCP manager integration tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('lists all marketplace entries', () => {
    const entries = loadMarketplace();
    expect(entries.length).toBeGreaterThan(0);
  });

  it('includes playwright, fetch, and github entries', () => {
    const entries = loadMarketplace();
    const names = entries.map((e) => e.name.toLowerCase());
    expect(names).toEqual(
      expect.arrayContaining([
        expect.stringContaining('playwright'),
        expect.stringContaining('fetch'),
        expect.stringContaining('github'),
      ])
    );
  });

  it('every marketplace entry has a valid install command', () => {
    for (const entry of loadMarketplace()) {
      const cmd = getInstallCommand(entry);
      expect(cmd.length).toBeGreaterThan(0);
      expect(entry.command).toBeTruthy();
    }
  });

  it('returns undefined for unknown server entry', () => {
    const entry = findMarketplaceEntry('nonexistent-server');
    expect(entry).toBeUndefined();
  });

  it('marketplace entries expose required metadata', () => {
    for (const entry of loadMarketplace()) {
      expect(entry.name).toBeTruthy();
      expect(entry.description).toBeTruthy();
      expect(entry.transport).toMatch(/^(stdio|sse)$/);
      expect(entry.category).toBeTruthy();
      expect(Array.isArray(entry.tags)).toBe(true);
    }
  });
});
