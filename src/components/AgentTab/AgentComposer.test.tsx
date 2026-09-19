import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentComposer } from './AgentComposer';
import { expandMentions } from '../../lib/coding/mentions';
import { runGitCommand } from '../../lib/coding/tauri';
import type { CategorizedModels } from '../../hooks/useCloudModels';

vi.mock('../../lib/coding/tauri', () => ({
  runGitCommand: vi.fn(async (_root: string, args: string[]) => {
    if (args[0] === 'branch') return 'main\nfeature-x\nrelease/1.0\n';
    if (args[0] === 'checkout') return '';
    return '';
  }),
  globSearch: vi.fn(async () => []),
  searchCode: vi.fn(async () => []),
  lspWorkspaceSymbols: vi.fn(async () => []),
  mcpListServers: vi.fn(async () => []),
  logFlow: vi.fn(),
}));

const mockedRunGitCommand = vi.mocked(runGitCommand);

vi.mock('../../lib/coding/mentions', () => ({
  expandMentions: vi.fn((message: string) =>
    Promise.resolve(
      message
        .replace('@folder/src', '(folder src: a.ts, b.ts)')
        .replace('@src/file.ts', '<file path="src/file.ts">content</file>'),
    ),
  ),
  // The composer imports the full mentions API; stub the remainder so the
  // mock factory matches the module's real exports.
  detectMentionTrigger: vi.fn(() => null),
  insertMention: vi.fn((text: string, _caret: number, value: string) => text),
  fetchMentionSuggestions: vi.fn(async () => []),
  invalidateMentionCache: vi.fn(),
}));

const mockedExpandMentions = vi.mocked(expandMentions);

vi.mock('../../lib/coding/skills', () => ({
  loadAgentSkills: vi.fn(async () => [
    {
      id: 'code-review',
      name: 'Code Review',
      description: 'Review a diff',
      content: 'Review instructions',
      allowImplicitInvocation: true,
    },
    {
      id: 'api-conventions',
      name: 'API Conventions',
      description: 'HTTP handler style',
      content: 'Convention body',
      allowImplicitInvocation: true,
    },
  ]),
  formatSkillDefinitions: vi.fn(() => ''),
}));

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

  it('does not drop an @file expansion before sending', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer({ workspaceRoot: '/ws' });

    await user.type(screen.getByPlaceholderText(/Do anything/), 'review @src/file.ts');
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith(
        'review <file path="src/file.ts">content</file>',
        undefined,
      );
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
  beforeEach(() => {
    mockedRunGitCommand.mockClear();
  });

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

  it('lists branches on open and switches on click', async () => {
    const user = userEvent.setup();
    const onBranchChange = vi.fn();
    renderComposer({
      projectName: 'p',
      branchName: 'main',
      workspaceRoot: '/some/path',
      hasMessages: false,
      onBranchChange,
    });

    // Open the dropdown via the pill below the composer controls.
    await user.click(screen.getByText('main'));
    // Branch list is loaded lazily from git.
    const branchItem = await screen.findByText('feature-x');
    await user.click(branchItem);

    expect(mockedRunGitCommand).toHaveBeenCalledWith('/some/path', ['branch', '--format=%(refname:short)']);
    expect(mockedRunGitCommand).toHaveBeenCalledWith('/some/path', ['checkout', 'feature-x']);
    expect(onBranchChange).toHaveBeenCalledWith('feature-x');
  });

  it('lists skill names directly in the slash picker', async () => {
    const user = userEvent.setup();
    renderComposer({ projectName: 'p', workspaceRoot: '/some/path', hasMessages: false });

    await user.type(screen.getByPlaceholderText(/Do anything/), '/');

    // Skills appear as first-class slash entries alongside the meta commands.
    expect(await screen.findByText('/skills Code Review')).toBeInTheDocument();
    expect(screen.getByText('/skills API Conventions')).toBeInTheDocument();
  });

  it('inserts /skills "<id>" when a skill entry is picked from the slash menu', async () => {
    const user = userEvent.setup();
    renderComposer({ projectName: 'p', workspaceRoot: '/some/path', hasMessages: false });

    await user.type(screen.getByPlaceholderText(/Do anything/), '/');
    await user.click(await screen.findByText('/skills Code Review'));

    expect((screen.getByPlaceholderText(/Do anything/) as HTMLTextAreaElement).value).toBe(
      '/skills "code-review" ',
    );
  });

  it('surfaces a checkout failure instead of silently closing the dropdown', async () => {
    const user = userEvent.setup();
    const onBranchChange = vi.fn();
    mockedRunGitCommand.mockImplementation(async (_root: string, args: string[]) => {
      if (args[0] === 'branch') return 'main\nfeature-x\n';
      if (args[0] === 'checkout') throw new Error('Your local changes would be overwritten by checkout');
      return '';
    });
    renderComposer({
      projectName: 'p',
      branchName: 'main',
      workspaceRoot: '/some/path',
      hasMessages: false,
      onBranchChange,
    });

    await user.click(screen.getByText('main'));
    const branchItem = await screen.findByText('feature-x');
    await user.click(branchItem);

    // The failure must not be swallowed: the composer should surface it.
    await waitFor(() => {
      expect(screen.getByText(/could not switch|overwritten|failed/i)).toBeInTheDocument();
    });
    expect(onBranchChange).not.toHaveBeenCalled();
  });
});
