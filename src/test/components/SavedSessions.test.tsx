import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { SavedSessions } from '../../components/TeamAdmin/SavedSessions';

const mockedInvoke = vi.mocked(invoke);

describe('SavedSessions', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not query when workspaceRoot is empty', () => {
    render(<SavedSessions workspaceRoot="" />);
    expect(mockedInvoke).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /Saved Checkpoints/i })).toBeInTheDocument();
  });

  it('lists saved sessions for a workspace', async () => {
    mockedInvoke.mockResolvedValueOnce([
      {
        id: 'saved-1',
        session_id: 'session-1',
        title: 'Checkpoint Alpha',
        model_name: 'llama3',
        workspace_root: '/workspace',
        checkpoint_ref: 'abc12345',
        messages: [{ id: 'm1', session_id: 'session-1', role: 'user', content: 'hello', created_at: '2024-01-01T00:00:00Z' }],
        tool_calls: [],
        metadata: {},
        created_at: 1704067200,
        updated_at: 1704067200,
      },
    ]);

    render(<SavedSessions workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('Checkpoint Alpha')).toBeInTheDocument();
    });

    expect(mockedInvoke).toHaveBeenCalledWith('list_saved_sessions', { workspaceRoot: '/workspace' });
    expect(screen.getByText(/llama3/i)).toBeInTheDocument();
    expect(screen.getByText(/Git checkpoint abc12345/i)).toBeInTheDocument();
  });

  it('shows empty state when no saved sessions exist', async () => {
    mockedInvoke.mockResolvedValueOnce([]);
    render(<SavedSessions workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText(/No saved checkpoints/i)).toBeInTheDocument();
    });
  });

  it('restores a session when restore is clicked', async () => {
    mockedInvoke.mockResolvedValueOnce([
      {
        id: 'saved-1',
        session_id: 'session-1',
        title: 'Checkpoint Alpha',
        model_name: 'llama3',
        workspace_root: '/workspace',
        messages: [],
        tool_calls: [],
        metadata: {},
        created_at: 1704067200,
        updated_at: 1704067200,
      },
    ]);
    mockedInvoke.mockResolvedValueOnce({ id: 'session-1', title: 'Checkpoint Alpha', model_name: 'llama3', workspace_root: '/workspace', created_at: '2024-01-01T00:00:00Z', updated_at: '2024-01-01T00:00:00Z' });

    render(<SavedSessions workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('Checkpoint Alpha')).toBeInTheDocument();
    });

    const restoreButton = screen.getByRole('button', { name: /Restore/i });
    fireEvent.click(restoreButton);

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenLastCalledWith('restore_agent_session', { savedSessionId: 'saved-1' });
    });

    expect(await screen.findByText(/Session restored/i)).toBeInTheDocument();
  });

  it('deletes a session when delete is confirmed', async () => {
    mockedInvoke.mockResolvedValueOnce([
      {
        id: 'saved-1',
        session_id: 'session-1',
        title: 'Checkpoint Alpha',
        model_name: 'llama3',
        workspace_root: '/workspace',
        messages: [],
        tool_calls: [],
        metadata: {},
        created_at: 1704067200,
        updated_at: 1704067200,
      },
    ]);
    mockedInvoke.mockResolvedValueOnce(undefined);
    mockedInvoke.mockResolvedValueOnce([]);

    render(<SavedSessions workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('Checkpoint Alpha')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Delete Checkpoint Alpha$/i }));
    // Deleting asks for confirmation in an in-app dialog.
    fireEvent.click(await screen.findByRole('button', { name: /^Delete checkpoint$/i }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenLastCalledWith('delete_saved_session', { id: 'saved-1' });
    });

    expect(mockedInvoke).toHaveBeenCalledWith('list_saved_sessions', { workspaceRoot: '/workspace' });
  });

  it('displays an error when listing fails', async () => {
    mockedInvoke.mockRejectedValueOnce(new Error('Database error'));
    render(<SavedSessions workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText(/Database error/i)).toBeInTheDocument();
    });
  });
});
