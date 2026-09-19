import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_ENCRYPTED_PREFIX, mockHandlers } from '../../lib/tauriMock';

const MOCK_VAULT_KEY = 'openllm-studio-mock-vault-v1';

describe('browser mock secret vault', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('stores tagged values in an isolated vault and loads plaintext only in memory', async () => {
    await mockHandlers.set_app_secret({ name: 'huggingface', value: 'hf-secret' });

    const stored = window.localStorage.getItem(MOCK_VAULT_KEY);
    expect(stored).toContain(MOCK_ENCRYPTED_PREFIX);
    expect(stored).not.toContain('hf-secret');
    expect(window.localStorage.getItem('openllm-huggingface-api-key')).toBeNull();
    await expect(mockHandlers.get_app_secrets({})).resolves.toEqual({ huggingface: 'hf-secret' });
  });

  it('rejects a plaintext value injected into the mock vault', async () => {
    window.localStorage.setItem(MOCK_VAULT_KEY, JSON.stringify({ openai: 'plain-text' }));

    await expect(mockHandlers.get_app_secrets({})).rejects.toThrow(/encrypted token/);
  });
});
