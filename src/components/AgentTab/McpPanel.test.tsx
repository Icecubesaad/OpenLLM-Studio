import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { McpPanel } from './McpPanel';

const mcpListServers = vi.fn();
const mcpListTools = vi.fn();
const mcpStartServer = vi.fn();
const mcpStopServer = vi.fn();

vi.mock('../../lib/coding/tauri', () => ({
  mcpListServers: (...args: unknown[]) => mcpListServers(...args),
  mcpListTools: (...args: unknown[]) => mcpListTools(...args),
  mcpStartServer: (...args: unknown[]) => mcpStartServer(...args),
  mcpStopServer: (...args: unknown[]) => mcpStopServer(...args),
}));

describe('McpPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mcpListServers.mockResolvedValue([]);
    mcpListTools.mockResolvedValue([]);
    mcpStartServer.mockResolvedValue(undefined);
    mcpStopServer.mockResolvedValue(undefined);
  });

  it('shows running server status and namespaced agent-callable tools', async () => {
    mcpListServers.mockResolvedValue([
      {
        name: 'github',
        transport: 'stdio',
        running: true,
        tool_count: 1,
        error: null,
        last_log: null,
      },
    ]);
    mcpListTools.mockResolvedValue([
      {
        server_name: 'github',
        tool_name: 'create_issue',
        namespaced_name: 'mcp_github__create_issue',
        description: 'Create a GitHub issue',
        input_schema: {},
      },
    ]);

    render(<McpPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('github')).toBeInTheDocument();
    });
    expect(screen.getByText('running')).toBeInTheDocument();
    expect(screen.getByText('1 tool')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /expand github tools/i }));
    expect(screen.getByText('mcp_github__create_issue')).toBeInTheDocument();
    expect(screen.getByText('Create a GitHub issue')).toBeInTheDocument();
  });

  it('offers the MCP marketplace when no servers are configured', async () => {
    const open = vi.fn();
    render(<McpPanel workspaceRoot="/workspace" onOpenMcpPage={open} />);

    await waitFor(() => {
      expect(screen.getByText('No MCP servers configured')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /browse mcp marketplace/i }));
    expect(open).toHaveBeenCalledOnce();
  });

  it('shows a retryable error when status loading fails', async () => {
    mcpListServers.mockRejectedValueOnce(new Error('MCP daemon unavailable'));
    render(<McpPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('MCP daemon unavailable')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(mcpListServers).toHaveBeenCalledTimes(2);
    });
  });
});
