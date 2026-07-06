import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionSidebar } from './SessionSidebar';
import type { ChatSession } from '../../lib/coding/types';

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
  it('renders New chat button and clicking calls onNewSession', async () => {
    const user = userEvent.setup();
    const { onNewSession } = renderSessionSidebar();

    const button = screen.getByRole('button', { name: /^New chat$/i });
    await user.click(button);

    expect(onNewSession).toHaveBeenCalledTimes(1);
  });

  it('renders MCP button and clicking calls onOpenPlugins', async () => {
    const user = userEvent.setup();
    const { onOpenPlugins } = renderSessionSidebar();

    const button = screen.getByRole('button', { name: /MCP/i });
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
    expect(onSelectSession).toHaveBeenCalledWith('session-1');
  });

  it('shows "No project open" Open project button when workspaceRoot is null', async () => {
    const user = userEvent.setup();
    const { onOpenProject } = renderSessionSidebar({ workspaceRoot: null });

    expect(screen.getByText('No project open')).toBeInTheDocument();

    const button = screen.getByRole('button', { name: /Open project/i });
    await user.click(button);

    expect(onOpenProject).toHaveBeenCalledTimes(1);
  });
});
