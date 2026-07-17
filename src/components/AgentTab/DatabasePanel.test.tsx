import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { DatabasePanel } from './DatabasePanel';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>('../../lib/coding/tauri');
  return {
    ...actual,
    listAgentSessions: vi.fn(),
    getAgentMessages: vi.fn(),
  };
});

const listAgentSessions = vi.mocked(tauri.listAgentSessions);
const getAgentMessages = vi.mocked(tauri.getAgentMessages);

describe('DatabasePanel', () => {
  beforeEach(() => {
    listAgentSessions.mockReset();
    getAgentMessages.mockReset();
  });

  it('renders stored sessions and messages', async () => {
    listAgentSessions.mockResolvedValue([
      { id: 's1', title: 'Session 1', model_name: 'llama3.2', workspace_root: '/p', created_at: '', updated_at: '' },
    ]);
    getAgentMessages.mockResolvedValue([
      { id: 'm1', session_id: 's1', role: 'user', content: 'hello', tool_calls_json: null, created_at: '' },
    ]);

    render(<DatabasePanel workspaceRoot="/workspace" activeSessionId="s1" />);

    expect(await screen.findByText('Session 1')).toBeTruthy();
    expect(await screen.findByText(/hello/)).toBeTruthy();
    expect(screen.getByText(/1 session stored/)).toBeTruthy();
  });

  it('shows empty state when no sessions exist', async () => {
    listAgentSessions.mockResolvedValue([]);
    getAgentMessages.mockResolvedValue([]);

    render(<DatabasePanel workspaceRoot="/workspace" />);

    expect(await screen.findByText(/No sessions stored yet/)).toBeTruthy();
  });

  it('re-reads the DB when Refresh is clicked', async () => {
    listAgentSessions.mockResolvedValue([]);
    getAgentMessages.mockResolvedValue([]);

    render(<DatabasePanel workspaceRoot="/workspace" />);
    await waitFor(() => expect(listAgentSessions).toHaveBeenCalledTimes(1));

    const refreshBtn = screen.getByText('Refresh');
    fireEvent.click(refreshBtn);
    await waitFor(() => expect(listAgentSessions).toHaveBeenCalledTimes(2));
  });

  it('surfaces a DB read error', async () => {
    listAgentSessions.mockRejectedValue(new Error('boom'));
    render(<DatabasePanel workspaceRoot="/workspace" />);
    expect(await screen.findByText(/DB read failed: boom/)).toBeTruthy();
  });
});
