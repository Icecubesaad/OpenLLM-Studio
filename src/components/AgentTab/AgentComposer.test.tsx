import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentComposer } from './AgentComposer';
import type { CategorizedModels } from '../../hooks/useCloudModels';

const categorizedModels: CategorizedModels = {
  local: ['llama3', 'qwen2'],
  openrouter: [
    { id: 'openrouter-model', name: 'OpenRouter Model', provider: 'openrouter' },
  ],
  openai: [{ id: 'gpt-4o', name: 'GPT-4o', provider: 'openai' }],
  claude: [{ id: 'claude-3-5', name: 'Claude 3.5', provider: 'claude' }],
};

function renderComposer(props: Partial<Parameters<typeof AgentComposer>[0]> = {}) {
  const onModelChange = vi.fn();
  const onModeChange = vi.fn();
  const onSend = vi.fn();
  const view = render(
    <AgentComposer
      agentMode="build"
      onModeChange={onModeChange}
      onSend={onSend}
      selectedModel="llama3"
      categorizedModels={categorizedModels}
      onModelChange={onModelChange}
      {...props}
    />,
  );
  return { ...view, onModelChange, onModeChange, onSend };
}

describe('AgentComposer model dropdown', () => {
  it('displays the currently selected model name', () => {
    renderComposer({ selectedModel: 'gpt-4o' });
    expect(screen.getByText('GPT-4o')).toBeInTheDocument();
  });

  it('displays a local model id when a local model is selected', () => {
    renderComposer({ selectedModel: 'qwen2' });
    expect(screen.getByText('qwen2')).toBeInTheDocument();
  });

  it('opens the dropdown and calls onModelChange with the selected model id', async () => {
    const user = userEvent.setup();
    const { onModelChange } = renderComposer({ selectedModel: 'llama3' });

    await user.click(screen.getByRole('button', { name: /llama3/i }));

    await user.click(screen.getByRole('option', { name: 'GPT-4o' }));

    expect(onModelChange).toHaveBeenCalledTimes(1);
    expect(onModelChange).toHaveBeenCalledWith('gpt-4o');
  });

  it('marks the currently selected option with aria-selected', async () => {
    const user = userEvent.setup();
    renderComposer({ selectedModel: 'claude-3-5' });

    await user.click(screen.getByRole('button', { name: /Claude 3.5/i }));

    expect(screen.getByRole('option', { name: 'Claude 3.5' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: 'llama3' })).toHaveAttribute('aria-selected', 'false');
  });
});
