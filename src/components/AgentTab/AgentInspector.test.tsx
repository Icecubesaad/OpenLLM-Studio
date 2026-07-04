import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { useRef } from 'react';
import { AgentInspector, type AgentInspectorHandle, type InspectorView } from './AgentInspector';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>('../../lib/coding/tauri');
  return {
    ...actual,
    runGitCommand: vi.fn(),
  };
});

const runGitCommand = vi.mocked(tauri.runGitCommand);

function mockGitStatus(output: string) {
  runGitCommand.mockResolvedValueOnce(output);
}

function TestHarness({ defaultView }: { defaultView?: InspectorView }) {
  const ref = useRef<AgentInspectorHandle>(null);
  return (
    <div>
      <AgentInspector ref={ref} workspaceRoot="/workspace" defaultView={defaultView} />
      <button
        type="button"
        onClick={() =>
          ref.current?.openView({
            type: 'file',
            path: 'src/index.ts',
            content: 'console.log("hello");',
          })
        }
      >
        Open file
      </button>
      <button
        type="button"
        onClick={() =>
          ref.current?.openView({
            type: 'command',
            command: 'ls',
            output: 'src\npackage.json',
          })
        }
      >
        Open command
      </button>
    </div>
  );
}

describe('AgentInspector', () => {
  beforeEach(() => {
    runGitCommand.mockReset();
    runGitCommand.mockResolvedValue('');
  });

  it('renders the environment view by default', async () => {
    render(<AgentInspector workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('Environment')).toBeInTheDocument();
    });
    expect(screen.getByText('Changes')).toBeInTheDocument();
    expect(screen.getByText('Local')).toBeInTheDocument();
  });

  it('renders a file view when provided as default', () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'file', path: 'README.md', content: '# Hello' }}
      />
    );

    expect(screen.getByText('README.md')).toBeInTheDocument();
    expect(screen.getByText('# Hello')).toBeInTheDocument();
  });

  it('switches views via the ref handle', async () => {
    render(<TestHarness />);

    await waitFor(() => {
      expect(screen.getByText('Environment')).toBeInTheDocument();
    });

    act(() => {
      screen.getByRole('button', { name: /open file/i }).click();
    });

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });
    expect(screen.getByText('console.log("hello");')).toBeInTheDocument();
  });

  it('renders a diff view', () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{
          type: 'diff',
          path: 'src/index.ts',
          oldText: 'old',
          newText: 'new',
        }}
      />
    );

    expect(screen.getByText(/Diff: src\/index.ts/i)).toBeInTheDocument();
    expect(screen.getByTestId('diff-viewer')).toBeInTheDocument();
  });

  it('renders a command view', () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'command', command: 'ls', output: 'src' }}
      />
    );

    expect(screen.getByText('ls')).toBeInTheDocument();
    expect(screen.getByText('src')).toBeInTheDocument();
  });

  it('returns to the environment view from the back button', async () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'command', command: 'ls', output: 'src' }}
      />
    );

    expect(screen.getByText('ls')).toBeInTheDocument();

    act(() => {
      screen.getByRole('button', { name: /back/i }).click();
    });

    await waitFor(() => {
      expect(screen.getByText('Environment')).toBeInTheDocument();
    });
  });
});
