import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from './tauriInvoke';

describe('browser admin REST bridge', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('keeps the existing mock behaviour when no endpoint is configured', async () => {
    const providers = await invoke<unknown[]>('provider_list');
    expect(Array.isArray(providers)).toBe(true);
  });

  it('still throws for an admin command with no mock and no endpoint', async () => {
    await expect(invoke('passport_metadata')).rejects.toThrow(
      'Command passport_metadata not found',
    );
  });

  it('posts {cmd,args} with a bearer token to the localStorage endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, trust: 'self-attested' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem('openllm.admin.api', 'https://admin.example/api/admin/invoke');
    localStorage.setItem('openllm.admin.token', 'secret-token');

    const result = await invoke<{ ok: boolean; trust: string }>('passport_metadata', {
      detail: 'summary',
    });

    expect(result).toEqual({ ok: true, trust: 'self-attested' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://admin.example/api/admin/invoke');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer secret-token',
    });
    expect(JSON.parse(String(init.body))).toEqual({
      cmd: 'passport_metadata',
      args: { detail: 'summary' },
    });
  });

  it('falls back to the VITE_OPENLLM_ADMIN_API env endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ valid: true, checked: 4 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('VITE_OPENLLM_ADMIN_API', 'https://env.example/admin/invoke');

    const result = await invoke<{ valid: boolean }>('verify_audit_chain');

    expect(result.valid).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://env.example/admin/invoke');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer ' });
    expect(JSON.parse(String(init.body))).toEqual({ cmd: 'verify_audit_chain', args: {} });
  });

  it('prefers the localStorage endpoint over the env endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('VITE_OPENLLM_ADMIN_API', 'https://env.example/admin/invoke');
    localStorage.setItem('openllm.admin.api', 'https://storage.example/admin/invoke');

    await invoke('get_usage_stats');
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      'https://storage.example/admin/invoke',
    );
  });

  it('does not forward non-admin commands even when an endpoint is set', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem('openllm.admin.api', 'https://admin.example/api/admin/invoke');

    await expect(invoke('some_unmocked_editor_command')).rejects.toThrow(
      'Command some_unmocked_editor_command not found',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces a rejected admin call with its HTTP status', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => 'unauthorized',
    });
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem('openllm.admin.api', 'https://admin.example/api/admin/invoke');

    await expect(invoke('intake_list')).rejects.toThrow('failed (401): unauthorized');
  });
});
