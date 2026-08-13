import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentComposer } from './AgentComposer';
import { expandMentions } from '../../lib/coding/mentions';
import type { CategorizedModels } from '../../hooks/useCloudModels';

vi.mock('../../lib/coding/mentions', () => ({
  expandMentions: vi.fn((message: string) =>
    Promise.resolve(message.replace('@folder/src', '(folder src: a.ts, b.ts)')),
  ),
  // The composer imports the full mentions API; stub the remainder so the
  // mock factory matches the module's real exports.
  detectMentionTrigger: vi.fn(() => null),
  insertMention: vi.fn((text: string, _caret: number, value: string) => text),
  fetchMentionSuggestions: vi.fn(async () => []),
  invalidateMentionCache: vi.fn(),
}));

const mockedExpandMentions = vi.mocked(expandMentions);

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

describe('AgentComposer mention expansion', () => {
  it('expands @folder mentions before sending', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer({ workspaceRoot: '/ws' });

    const textarea = screen.getByPlaceholderText(/Do anything/);
    await user.type(textarea, 'look at @folder/src');
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(mockedExpandMentions).toHaveBeenCalledWith('look at @folder/src', '/ws');
      expect(onSend).toHaveBeenCalledWith('look at (folder src: a.ts, b.ts)', undefined);
    });
  });
});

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

describe('AgentComposer context chips', () => {
  it('renders the project name as a non-interactive label (not a button)', () => {
    renderComposer({ projectName: 'my-cool-project', hasMessages: false });
    const label = screen.getByText('my-cool-project');
    expect(label).toBeInTheDocument();
    // The chip must not be a clickable button (it used to open the folder dialog).
    expect(label.closest('button')).toBeNull();
  });

  it('keeps the branch pill interactive', () => {
    renderComposer({ projectName: 'p', branchName: 'feature-x', workspaceRoot: '/some/path', hasMessages: false });
    expect(screen.getByText('feature-x').closest('button')).not.toBeNull();
  });
});
