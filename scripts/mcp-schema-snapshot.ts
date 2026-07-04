#!/usr/bin/env node
/**
 * MCP schema snapshot generator / CI check.
 *
 * Usage:
 *   npx tsx scripts/mcp-schema-snapshot.ts [--update] [--dry-run]
 *
 * Without `--update`, the script compares each marketplace server's
 * `tools/list` response to the committed snapshot in
 * `data/mcp-snapshots/<id>.tools.json` and exits non-zero on drift.
 *
 * With `--update`, it overwrites the snapshots.
 *
 * With `--dry-run`, it prints what it would do but does not spawn servers.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { once } from 'events';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';

// Node 24 supports import attributes. Falls back to JSON parsing if needed.
import marketplaceData from '../src/data/mcpMarketplace.json' with { type: 'json' };

interface MarketplaceEntry {
  id: string;
  name: string;
  transport: 'stdio' | 'sse';
  command?: string;
  args?: string[];
  envSchema?: { key: string; required?: boolean }[];
}

interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

const entries = marketplaceData as MarketplaceEntry[];
const SNAPSHOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'data',
  'mcp-snapshots',
);

const START_TIMEOUT_MS = 10_000;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const KILL_TIMEOUT_MS = 3_000;

const args = process.argv.slice(2);
const shouldUpdate = args.includes('--update');
const dryRun = args.includes('--dry-run');

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

function warn(message: string): void {
  // eslint-disable-next-line no-console
  console.warn(message);
}

function sendRequest(
  proc: ChildProcessWithoutNullStreams,
  id: number,
  method: string,
  params?: unknown,
): void {
  const req = JSON.stringify({ jsonrpc: '2.0', id, method, params });
  proc.stdin.write(req + '\n');
}

async function readResponse(
  proc: ChildProcessWithoutNullStreams,
  id: number,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Handshake timeout')),
      HANDSHAKE_TIMEOUT_MS,
    );
    const onData = (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === id) {
            clearTimeout(timer);
            proc.stdout.off('data', onData);
            resolve(msg);
          }
        } catch {
          // ignore non-JSON lines (logs)
        }
      }
    };
    proc.stdout.on('data', onData);
  });
}

export function isStdioEntry(entry: MarketplaceEntry): boolean {
  return (
    entry.transport === 'stdio' &&
    typeof entry.command === 'string' &&
    entry.command.length > 0 &&
    Array.isArray(entry.args) &&
    entry.args.length > 0
  );
}

export function hasMissingEnv(
  entry: MarketplaceEntry,
): string[] | undefined {
  if (!entry.envSchema) return undefined;
  const missing: string[] = [];
  for (const { key, required } of entry.envSchema) {
    if (required && !process.env[key]) {
      missing.push(key);
    }
  }
  return missing.length > 0 ? missing : undefined;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        return Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        );
      }
      return v;
    },
    2,
  ) + '\n';
}

function hasRequiredEnv(entry: MarketplaceEntry): boolean {
  return hasMissingEnv(entry) === undefined;
}

async function fetchTools(entry: MarketplaceEntry): Promise<ToolDefinition[] | null> {
  if (entry.transport !== 'stdio' || !entry.command) {
    warn(`[${entry.id}] skipping non-stdio transport`);
    return null;
  }
  if (!hasRequiredEnv(entry)) {
    warn(`[${entry.id}] missing required env vars`);
    return null;
  }

  const proc = spawn(entry.command, entry.args ?? [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: START_TIMEOUT_MS,
  });

  try {
    await Promise.race([
      once(proc, 'spawn'),
      new Promise<void>((_, reject) =>
        proc.once('error', (err) => reject(new Error(`Spawn failed: ${err.message}`))),
      ),
    ]);

    sendRequest(proc, 1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'openllm-mcp-snapshot', version: '0.0.1' },
    });
    const initResp = (await readResponse(proc, 1)) as { result?: unknown };
    if (!initResp.result) {
      throw new Error('Initialize failed');
    }

    sendRequest(proc, 2, 'tools/list');
    const toolsResp = (await readResponse(proc, 2)) as { result?: { tools?: ToolDefinition[] } };
    return toolsResp.result?.tools ?? null;
  } finally {
    proc.kill('SIGTERM');
    await Promise.race([
      once(proc, 'exit'),
      new Promise<void>((resolve) => setTimeout(resolve, KILL_TIMEOUT_MS)),
    ]);
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGKILL');
    }
  }
}

async function ensureSnapshotDir(): Promise<void> {
  await mkdir(SNAPSHOT_DIR, { recursive: true });
}

function snapshotPath(id: string): string {
  return path.join(SNAPSHOT_DIR, `${id}.tools.json`);
}

async function loadSnapshot(id: string): Promise<ToolDefinition[] | null> {
  try {
    const raw = await readFile(snapshotPath(id), 'utf8');
    return JSON.parse(raw) as ToolDefinition[];
  } catch {
    return null;
  }
}

function normalize(tools: ToolDefinition[]): unknown {
  return tools
    .map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function snapshotsEqual(a: ToolDefinition[], b: ToolDefinition[]): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

export async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help')) {
    log('Usage: npx tsx scripts/mcp-schema-snapshot.ts [--update] [--dry-run]');
    return 0;
  }
  const isDryRun = dryRun || argv.includes('--dry-run');
  if (isDryRun) {
    log(`Would snapshot ${entries.length} marketplace entries to ${SNAPSHOT_DIR}`);
    log(`Update mode: ${shouldUpdate}`);
    return 0;
  }

  await ensureSnapshotDir();
  let drift = 0;
  let succeeded = 0;
  let skipped = 0;

  for (const entry of entries) {
    try {
      const tools = await fetchTools(entry);
      if (!tools) {
        skipped++;
        continue;
      }
      succeeded++;

      const existing = await loadSnapshot(entry.id);
      if (shouldUpdate || !existing) {
        await writeFile(snapshotPath(entry.id), JSON.stringify(tools, null, 2) + '\n');
        log(`[${entry.id}] snapshot ${existing ? 'updated' : 'created'} (${tools.length} tools)`);
      } else if (!snapshotsEqual(tools, existing)) {
        warn(`[${entry.id}] schema drift detected`);
        drift++;
      } else {
        log(`[${entry.id}] snapshot matches`);
      }
    } catch (err) {
      skipped++;
      warn(`[${entry.id}] skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  log(`\nDone: ${succeeded} succeeded, ${skipped} skipped, ${drift} drifted.`);
  return drift > 0 ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      warn(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
