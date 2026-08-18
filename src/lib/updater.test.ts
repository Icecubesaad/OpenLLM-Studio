import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sendCrashReport, checkForUpdates } from './updater';
import { invoke } from './tauriInvoke';

vi.mock('./tauriInvoke', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

beforeEach(() => {
  mockedInvoke.mockReset();
});

describe('sendCrashReport', () => {
  it('invokes report_crash with the reason and returns the report result', async () => {
    mockedInvoke.mockResolvedValue({
      reportId: 'abc-123',
      written: true,
      path: 'C:\\crash-reports\\crash-abc-123.json',
      uploaded: true,
      error: null,
    });

    const result = await sendCrashReport('Something went wrong in Chat');

    expect(mockedInvoke).toHaveBeenCalledWith('report_crash', {
      context: 'Something went wrong in Chat',
    });
    expect(result).toMatchObject({ reportId: 'abc-123', written: true, uploaded: true });
  });

  it('never throws — surfaces the failure as a status instead', async () => {
    mockedInvoke.mockRejectedValue(new Error('backend unreachable'));

    const result = await sendCrashReport('boom');
    expect(result).toMatchObject({ ok: false });
  });

  it('caps the context length so a huge error string cannot bloat the report', async () => {
    mockedInvoke.mockResolvedValue({ reportId: 'x', written: true, path: null, uploaded: false, error: null });
    await sendCrashReport('e'.repeat(5000));
    const arg = mockedInvoke.mock.calls[0][1] as { context: string };
    expect(arg.context.length).toBeLessThanOrEqual(2000);
  });
});

describe('tauri.conf.json distribution invariants', () => {
  it('updater endpoint points at the real repo, never the OWNER/REPO placeholder', () => {
    const conf = JSON.parse(
      readFileSync(resolve(process.cwd(), 'src-tauri/tauri.conf.json'), 'utf-8'),
    ) as {
      plugins: { updater: { endpoints: string[]; pubkey?: string } };
      bundle: { macOS: { signingIdentity: string }; windows?: { digestAlgorithm?: string; timestampUrl?: string } };
    };
    expect(conf.plugins.updater.endpoints[0]).not.toContain('OWNER/REPO');
    expect(conf.plugins.updater.endpoints[0]).toContain('github.com');
    // The updater signature public key must be present or the plugin rejects
    // every manifest and the app can never self-update.
    expect(conf.plugins.updater.pubkey).toBeTruthy();
  });

  it('macOS signing is env-overridable (APPLE_SIGNING_IDENTITY) and hardened runtime is on', () => {
    const conf = JSON.parse(
      readFileSync(resolve(process.cwd(), 'src-tauri/tauri.conf.json'), 'utf-8'),
    ) as { bundle: { macOS: { signingIdentity: string; hardenedRuntime?: boolean } } };
    // Ad-hoc default is fine for local builds; CI overrides via the env var.
    expect(conf.bundle.macOS.signingIdentity).toBe('-');
    expect(conf.bundle.macOS.hardenedRuntime).toBe(true);
  });

  it('Windows code signing declares digest + timestamp (thumbprint injected by CI)', () => {
    const conf = JSON.parse(
      readFileSync(resolve(process.cwd(), 'src-tauri/tauri.conf.json'), 'utf-8'),
    ) as { bundle: { windows: { digestAlgorithm?: string; timestampUrl?: string; certificateThumbprint?: string } } };
    expect(conf.bundle.windows?.digestAlgorithm).toBe('sha256');
    expect(conf.bundle.windows?.timestampUrl).toBeTruthy();
    // Thumbprint must NOT be committed — CI injects it into a gitignored
    // tauri.windows.conf.json so local builds stay unsigned.
    expect(conf.bundle.windows?.certificateThumbprint).toBeUndefined();
  });

  it('generated tauri.windows.conf.json is gitignored (never commits a cert thumbprint)', () => {
    const gitignore = readFileSync(resolve(process.cwd(), 'src-tauri/.gitignore'), 'utf-8');
    expect(gitignore).toContain('tauri.windows.conf.json');
  });
});

describe('checkForUpdates', () => {
  it('maps a null result to up-to-date', async () => {
    mockedInvoke.mockResolvedValue(null);
    expect(await checkForUpdates()).toEqual({ status: 'up-to-date' });
  });

  it('maps an available version to update-available with release info', async () => {
    mockedInvoke.mockResolvedValue({
      version: '0.1.8',
      body: 'Bug fixes',
      date: '2026-08-15T00:00:00Z',
    });
    expect(await checkForUpdates()).toEqual({
      status: 'update-available',
      update: { version: '0.1.8', body: 'Bug fixes', date: '2026-08-15T00:00:00Z' },
    });
  });

  it('reports unconfigured (not a scary error) when the backend rejects', async () => {
    mockedInvoke.mockRejectedValue(new Error('signature verification failed'));
    const result = await checkForUpdates();
    expect(result.status).toBe('unconfigured');
  });
});
