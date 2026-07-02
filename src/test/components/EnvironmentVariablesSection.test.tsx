import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EnvironmentVariablesSection } from '../../components/EnvironmentVariablesSection';
import * as tauri from '../../lib/tauri';
import * as store from '../../store/appStore';

vi.mock('../../store/appStore', () => ({
  useAppStore: vi.fn(),
}));
vi.mock('../../lib/tauri', () => ({
  getTeamEnforcementConfig: vi.fn(),
}));

describe('EnvironmentVariablesSection', () => {
  beforeEach(() => {
    vi.mocked(store.useAppStore).mockReturnValue({
      openRouterApiKey: null,
      claudeApiKey: null,
      openAiApiKey: null,
      setOpenRouterApiKey: vi.fn(),
      setClaudeApiKey: vi.fn(),
      setOpenAiApiKey: vi.fn(),
    } as any);
  });

  it('renders API key inputs when no force_local_only policy', async () => {
    vi.mocked(tauri.getTeamEnforcementConfig).mockResolvedValue({ force_local_only: false, enforce_shared_model_host: false, updated_at: 0 });
    render(<EnvironmentVariablesSection />);
    expect(await screen.findByLabelText(/OpenRouter API Key/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Claude API Key/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/OpenAI API Key/i)).toBeInTheDocument();
  });

  it('blocks API key inputs when force_local_only is true', async () => {
    vi.mocked(tauri.getTeamEnforcementConfig).mockResolvedValue({ force_local_only: true, enforce_shared_model_host: false, updated_at: 0 });
    render(<EnvironmentVariablesSection />);
    expect(await screen.findByText(/Cloud model API keys are disabled by your team policy/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/OpenRouter API Key/i)).toBeDisabled();
    expect(screen.getByLabelText(/Claude API Key/i)).toBeDisabled();
    expect(screen.getByLabelText(/OpenAI API Key/i)).toBeDisabled();
  });
});
