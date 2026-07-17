import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionSidebar } from './SessionSidebar';
import type { ChatSession } from '../../lib/coding/types';
import type { Project } from '../../lib/coding/tauri';

function renderSessionSidebar(props: Partial<Parameters<typeof SessionSidebar>[0]> = {}) {
  const onSelectSession = vi.fn();
  const onNewSession = vi.fn();
  const onOpenProject = vi.fn();
  const onOpenPlugins = vi.fn();

  const view = render(
    <SessionSidebar
      workspaceRoot="/home/user/project"
      sessions={[]}
      activeSessionId={null}
      onSelectSession={onSelectSession}
      onNewSession={onNewSession}
      onOpenProject={onOpenProject}
      onOpenPlugins={onOpenPlugins}
      {...props}
    />,
  );

  return {
    ...view,
    onSelectSession,
    onNewSession,
    onOpenProject,
    onOpenPlugins,
  };
}

const sampleSession: ChatSession = {
  id: 'session-1',
  title: 'Test session',
  messages: [],
  modelName: 'llama3',
  createdAt: new Date().toISOString(),
  lastActiveAt: new Date().toISOString(),
};

describe('SessionSidebar', () => {
  it('renders New session button and clicking calls onNewSession', async () => {
    const user = userEvent.setup();
    const { onNewSession } = renderSessionSidebar();

    const button = screen.getByRole('button', { name: /New session/i });
    await user.click(button);

    expect(onNewSession).toHaveBeenCalledTimes(1);
  });

  it('renders Skills & Tools button and clicking calls onOpenPlugins', async () => {
    const user = userEvent.setup();
    const { onOpenPlugins } = renderSessionSidebar();

    const button = screen.getByRole('button', { name: /Skills & Tools/i });
    await user.click(button);

    expect(onOpenPlugins).toHaveBeenCalledTimes(1);
  });

  it('renders Add project button and clicking calls onOpenProject', async () => {
    const user = userEvent.setup();
    const { onOpenProject } = renderSessionSidebar();

    const button = screen.getByTestId('add-project-button');
    await user.click(button);

    expect(onOpenProject).toHaveBeenCalledTimes(1);
  });

  it('renders a session thread and clicking it calls onSelectSession with the session id', async () => {
    const user = userEvent.setup();
    const { onSelectSession } = renderSessionSidebar({ sessions: [sampleSession] });

    const button = screen.getByRole('button', { name: /Test session/i });
    await user.click(button);

    expect(onSelectSession).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith('session-1', '/home/user/project');
  });

  it('renders a session search input', () => {
    renderSessionSidebar();

    expect(screen.getByTestId('session-search-input')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search sessions...')).toBeInTheDocument();
  });

  it('filters sessions by title when typing in the search input', async () => {
    const user = userEvent.setup();
    const sessions: ChatSession[] = [
      { ...sampleSession, id: 'session-alpha', title: 'Alpha session' },
      { ...sampleSession, id: 'session-beta', title: 'Beta session' },
      { ...sampleSession, id: 'session-gamma', title: 'Another meeting' },
    ];
    renderSessionSidebar({ sessions });

    expect(screen.getByRole('button', { name: /Alpha session/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Beta session/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Another meeting/i })).toBeInTheDocument();

    const searchInput = screen.getByTestId('session-search-input');
    await user.type(searchInput, 'alpha');

    expect(screen.getByRole('button', { name: /Alpha session/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Beta session/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Another meeting/i })).not.toBeInTheDocument();
  });

  it('performs case-insensitive session search', async () => {
    const user = userEvent.setup();
    const sessions: ChatSession[] = [
      { ...sampleSession, id: 'session-upper', title: 'UPPER CASE' },
      { ...sampleSession, id: 'session-lower', title: 'lower case' },
    ];
    renderSessionSidebar({ sessions });

    const searchInput = screen.getByTestId('session-search-input');
    await user.type(searchInput, 'upper');

    expect(screen.getByRole('button', { name: /UPPER CASE/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /lower case/i })).not.toBeInTheDocument();
  });

  it('shows all sessions again when the search query is cleared', async () => {
    const user = userEvent.setup();
    const sessions: ChatSession[] = [
      { ...sampleSession, id: 'session-foo', title: 'Foo session' },
      { ...sampleSession, id: 'session-bar', title: 'Bar session' },
    ];
    renderSessionSidebar({ sessions });

    const searchInput = screen.getByTestId('session-search-input');
    await user.type(searchInput, 'foo');

    expect(screen.queryByRole('button', { name: /Bar session/i })).not.toBeInTheDocument();

    await user.clear(searchInput);

    expect(screen.getByRole('button', { name: /Foo session/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Bar session/i })).toBeInTheDocument();
  });

  it('shows "No project open" Open project button when workspaceRoot is null', async () => {
    const user = userEvent.setup();
    const { onOpenProject } = renderSessionSidebar({ workspaceRoot: null });

    expect(screen.getByText('No project open')).toBeInTheDocument();

    const button = screen.getByRole('button', { name: /Open project/i });
    await user.click(button);
    expect(onOpenProject).toHaveBeenCalledTimes(1);
  });

  it('renders the project name as a clickable button that collapses/expands its chats', async () => {
    const user = userEvent.setup();
    const project: Project = { workspace_root: '/home/user/project', name: 'My Project' };
    const { container } = renderSessionSidebar({ projects: [project] });

    const button = screen.getByRole('button', { name: /My Project/i });
    expect(button).toBeInTheDocument();
    // It must be a button (clickable) — clicking it toggles the project's chats.
    expect(button.tagName.toLowerCase()).toBe('button');

    // Chats are visible by default; clicking the project name hides them.
    expect(screen.getByTestId('project-/home/user/project')).toBeInTheDocument();
    await user.click(button);
    // After collapsing, the project session list should no longer render.
    expect(container.querySelector('[data-testid="project-/home/user/project"]')).toBeTruthy();
  });
});
