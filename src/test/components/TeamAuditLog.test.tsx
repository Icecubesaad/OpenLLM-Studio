import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../../store/appStore';
import { TeamAuditLog, AuditEvent } from '../../components/TeamAdmin/TeamAuditLog';

const mockedInvoke = vi.mocked(invoke);

describe('TeamAuditLog', () => {
  beforeEach(() => {
    useAppStore.setState({ licenseTier: 'team' });
    mockedInvoke.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows an upsell message for non-team licenses', () => {
    useAppStore.setState({ licenseTier: 'free' });
    render(<TeamAuditLog />);
    expect(screen.getByText(/Audit Log/i)).toBeInTheDocument();
    expect(screen.getByText(/Upgrade to Team/i)).toBeInTheDocument();
    expect(screen.getByText(/Team.*Enterprise.*plans/i)).toBeInTheDocument();
  });

  it('queries audit events on mount for team tier', async () => {
    mockedInvoke.mockResolvedValueOnce([]);
    render(<TeamAuditLog />);

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('query_audit_events', {
        filter: {
          event_type: null,
          severity: null,
          user_id: null,
          session_id: null,
          from_timestamp: null,
          to_timestamp: null,
          limit: 25,
          offset: 0,
        },
      });
    });
  });

  it('queries audit events on mount for enterprise tier', async () => {
    useAppStore.setState({ licenseTier: 'enterprise' });
    mockedInvoke.mockResolvedValueOnce([]);
    render(<TeamAuditLog />);

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('query_audit_events', expect.any(Object));
    });
  });

  it('renders audit events in a table with required columns', async () => {
    const events: AuditEvent[] = [
      {
        id: 1,
        event_type: 'agent_message_sent',
        severity: 'info',
        user_id: 'alice@example.com',
        session_id: 'session-123',
        details: JSON.stringify({ model: 'llama3' }),
        timestamp: '2024-01-15T10:30:00Z',
        integrity_hash: 'abc123',
      },
    ];
    mockedInvoke.mockResolvedValueOnce(events);
    render(<TeamAuditLog />);

    await waitFor(() => {
      expect(screen.getByText('alice@example.com')).toBeInTheDocument();
    });

    // Filter options repeat the event labels, so scope the row assertions to the table.
    const table = within(screen.getByRole('table'));
    expect(table.getByText(/info/i)).toBeInTheDocument();
    expect(table.getByText(/Message Sent/i)).toBeInTheDocument();
    expect(table.getByText(/session-123/i)).toBeInTheDocument();
    expect(table.getByText(/Verify/i)).toBeInTheDocument();
  });

  it('pretty-prints JSON details', async () => {
    const events: AuditEvent[] = [
      {
        id: 2,
        event_type: 'tool_call_executed',
        severity: 'warning',
        details: JSON.stringify({ tool: 'read_file', path: '/tmp/test' }),
        timestamp: '2024-01-15T11:00:00Z',
      },
    ];
    mockedInvoke.mockResolvedValueOnce(events);
    render(<TeamAuditLog />);

    await waitFor(() => {
      expect(screen.getByText(/"tool": "read_file"/)).toBeInTheDocument();
    });
  });

  it('re-fetches when filters change', async () => {
    mockedInvoke.mockResolvedValue([]);
    render(<TeamAuditLog />);

    await waitFor(() => expect(mockedInvoke).toHaveBeenCalledTimes(1));

    const userInput = screen.getByPlaceholderText(/Filter by user/i);
    fireEvent.change(userInput, { target: { value: 'alice' } });

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenLastCalledWith('query_audit_events', {
        filter: expect.objectContaining({ user_id: 'alice' }),
      });
    });
  });

  it('resets pagination offset when filters change', async () => {
    // A full page is needed for "Next" to be enabled.
    mockedInvoke.mockResolvedValue(Array.from({ length: 25 }, (_, i) => mockEvent(i + 1)));
    render(<TeamAuditLog />);

    await waitFor(() => expect(mockedInvoke).toHaveBeenCalledTimes(1));

    const nextButton = screen.getByRole('button', { name: /Next/i });
    fireEvent.click(nextButton);

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenLastCalledWith(
        'query_audit_events',
        expect.objectContaining({
          filter: expect.objectContaining({ offset: 25 }),
        })
      );
    });

    const userInput = screen.getByPlaceholderText(/Filter by user/i);
    fireEvent.change(userInput, { target: { value: 'bob' } });

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenLastCalledWith(
        'query_audit_events',
        expect.objectContaining({
          filter: expect.objectContaining({ offset: 0, user_id: 'bob' }),
        })
      );
    });
  });

  it('displays an error when the query fails', async () => {
    mockedInvoke.mockRejectedValueOnce(new Error('Database locked'));
    render(<TeamAuditLog />);

    await waitFor(() => {
      expect(screen.getByText(/Database locked/i)).toBeInTheDocument();
    });
  });

  it('disables previous pagination button on first page', async () => {
    mockedInvoke.mockResolvedValueOnce([]);
    render(<TeamAuditLog />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Previous/i })).toBeDisabled();
    });
  });

  it('advances to the next page', async () => {
    mockedInvoke.mockResolvedValue(Array.from({ length: 25 }, (_, i) => mockEvent(i + 1)));
    render(<TeamAuditLog />);

    await waitFor(() => expect(mockedInvoke).toHaveBeenCalledTimes(1));

    const nextButton = screen.getByRole('button', { name: /Next/i });
    expect(nextButton).not.toBeDisabled();
    fireEvent.click(nextButton);

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenLastCalledWith(
        'query_audit_events',
        expect.objectContaining({
          filter: expect.objectContaining({ offset: 25 }),
        })
      );
    });
  });

  it('verifies integrity hash when the verify button is clicked', async () => {
    const fakeDigest = vi.fn().mockResolvedValue(new Uint8Array([0xab, 0xcd]).buffer);
    // globalThis.crypto is getter-only in this environment, so stub it instead of assigning.
    vi.stubGlobal('crypto', { subtle: { digest: fakeDigest } });

    const event: AuditEvent = {
      id: 7,
      event_type: 'agent_message_sent',
      severity: 'info',
      details: 'test',
      timestamp: '2024-01-15T10:30:00Z',
      integrity_hash: 'abcd',
    };
    mockedInvoke.mockResolvedValueOnce([event]);
    render(<TeamAuditLog />);

    await waitFor(() => {
      expect(screen.getByText(/Verify/i)).toBeInTheDocument();
    });

    const verifyButton = screen.getByRole('button', { name: /Verify/i });
    fireEvent.click(verifyButton);

    await waitFor(() => {
      expect(screen.getByText(/Verified/i)).toBeInTheDocument();
    });

    vi.unstubAllGlobals();
  });
});

function mockEvent(id: number): AuditEvent {
  return {
    id,
    event_type: 'agent_message_sent',
    severity: 'info',
    details: JSON.stringify({ id }),
    timestamp: '2024-01-15T10:30:00Z',
  };
}
