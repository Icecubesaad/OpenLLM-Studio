import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { MemoryPanel } from './MemoryPanel';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>('../../lib/coding/tauri');
  return {
    ...actual,
    readWorkspaceFile: vi.fn(),
    writeWorkspaceFile: vi.fn(),
  };
});

// The agent's memory tools write the knowledge graph through MemoryStore, so
// the panel is driven by these two methods plus the change event.
const recallAll = vi.fn();
const forgetById = vi.fn();

vi.mock('../../lib/coding/memoryStore', async () => {
  const actual =
    await vi.importActual<typeof import('../../lib/coding/memoryStore')>('../../lib/coding/memoryStore');
  return {
    ...actual,
    getMemoryStore: () => ({ recallAll, forgetById }),
  };
});

const { emitMemoryChange } = await import('../../lib/coding/memoryStore');

const readWorkspaceFile = vi.mocked(tauri.readWorkspaceFile);
const writeWorkspaceFile = vi.mocked(tauri.writeWorkspaceFile);

beforeEach(() => {
  readWorkspaceFile.mockReset();
  writeWorkspaceFile.mockReset();
  recallAll.mockReset();
  recallAll.mockResolvedValue([]);
  forgetById.mockReset();
  forgetById.mockResolvedValue(true);
});

describe('MemoryPanel', () => {
  it('shows a loading state initially', () => {
    readWorkspaceFile.mockImplementation(() => new Promise(() => {}));
    render(<MemoryPanel workspaceRoot="/workspace" />);

    expect(screen.getByText('Loading memory…')).toBeInTheDocument();
  });

  it('renders an empty textarea when no memory file exists', async () => {
    readWorkspaceFile.mockRejectedValue(new Error('not found'));
    render(<MemoryPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/notes, preferences, and project context/i)).toBeInTheDocument();
    });

    expect(screen.getByRole('tab', { name: /notes/i })).toHaveAttribute('aria-selected', 'true');
    const textarea = screen.getByPlaceholderText(/notes, preferences, and project context/i) as HTMLTextAreaElement;
    expect(textarea.value).toBe('');
  });

  it('treats path-validation failures as empty memory (not a hard error)', async () => {
    readWorkspaceFile.mockRejectedValue(new Error('Path is outside workspace root'));
    render(<MemoryPanel workspaceRoot="c:/users/saadq/proj" />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/notes, preferences, and project context/i)).toBeInTheDocument();
    });
    expect(screen.queryByText('Failed to load memory')).not.toBeInTheDocument();
  });

  it('treats invalid workspace root as empty memory so the editor stays usable', async () => {
    readWorkspaceFile.mockRejectedValue(new Error('Invalid workspace root: The system cannot find the path specified. (os error 3)'));
    render(<MemoryPanel workspaceRoot="c:/missing/project" />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/notes, preferences, and project context/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Failed to load memory/i)).not.toBeInTheDocument();
  });

  it('loads and displays the raw memory.md content', async () => {
    readWorkspaceFile.mockResolvedValue('# Project Notes\n\nPrefer TypeScript.');
    render(<MemoryPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      const textarea = screen.getByPlaceholderText(/notes, preferences, and project context/i) as HTMLTextAreaElement;
      expect(textarea.value).toContain('Prefer TypeScript');
    });

    expect(readWorkspaceFile).toHaveBeenCalledWith('.openllm/memory.md', '/workspace');
  });

  it('saves the edited content when Save is clicked', async () => {
    readWorkspaceFile.mockResolvedValue('');
    writeWorkspaceFile.mockResolvedValue(undefined);
    render(<MemoryPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/notes, preferences, and project context/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/notes, preferences, and project context/i);
    act(() => {
      fireEvent.change(textarea, { target: { value: 'New memory note.' } });
    });

    expect(screen.getByText('Unsaved')).toBeInTheDocument();

    act(() => {
      screen.getByRole('button', { name: /save/i }).click();
    });

    await waitFor(() => {
      expect(writeWorkspaceFile).toHaveBeenCalledWith('.openllm/memory.md', 'New memory note.', '/workspace');
    });

    expect(screen.queryByText('Unsaved')).not.toBeInTheDocument();
  });

  it('disables the Save button until the content changes', async () => {
    readWorkspaceFile.mockResolvedValue('Existing note.');
    render(<MemoryPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/notes, preferences, and project context/i)).toBeInTheDocument();
    });

    const saveButton = screen.getByRole('button', { name: /save/i });
    expect(saveButton).toBeDisabled();

    const textarea = screen.getByPlaceholderText(/notes, preferences, and project context/i);
    act(() => {
      fireEvent.change(textarea, { target: { value: 'Existing note. Updated.' } });
    });

    expect(saveButton).not.toBeDisabled();
  });

  it('displays an error when loading fails for an unexpected reason', async () => {
    readWorkspaceFile.mockRejectedValue(new Error('permission denied'));
    render(<MemoryPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('permission denied')).toBeInTheDocument();
    });
  });

  // Regression: the panel used to read only .openllm/memory.md while the
  // memory_store / memory_recall / memory_forget agent tools wrote the
  // knowledge graph in .openllm/memory.json. Everything the agent remembered
  // was therefore invisible in the sidebar.
  describe('agent knowledge-graph facts', () => {
    it('surfaces facts written by the memory_store tool', async () => {
      readWorkspaceFile.mockResolvedValue('');
      recallAll.mockResolvedValue([
        {
          id: 'f1',
          entity: 'build',
          relation: 'uses',
          observation: 'vite with the tauri plugin',
          tags: ['tooling'],
          timestamp: '2026-07-30T10:00:00.000Z',
        },
      ]);

      render(<MemoryPanel workspaceRoot="/workspace" />);

      // Auto-reveals the agent memory tab because facts exist.
      await waitFor(() => {
        expect(screen.getByText('vite with the tauri plugin')).toBeInTheDocument();
      });
      expect(screen.getByText('build')).toBeInTheDocument();
      expect(screen.getByText('uses')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /agent memory/i })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it('stays on notes and shows an empty state when nothing is remembered', async () => {
      readWorkspaceFile.mockResolvedValue('');
      recallAll.mockResolvedValue([]);

      render(<MemoryPanel workspaceRoot="/workspace" />);

      await waitFor(() => {
        expect(screen.getByRole('tab', { name: /notes/i })).toHaveAttribute(
          'aria-selected',
          'true',
        );
      });

      act(() => {
        screen.getByRole('tab', { name: /agent memory/i }).click();
      });

      expect(screen.getByText('Nothing remembered yet')).toBeInTheDocument();
    });

    it('forgets a single fact via forgetById', async () => {
      readWorkspaceFile.mockResolvedValue('');
      recallAll.mockResolvedValue([
        {
          id: 'f1',
          entity: 'build',
          relation: 'uses',
          observation: 'vite with the tauri plugin',
          tags: [],
          timestamp: '2026-07-30T10:00:00.000Z',
        },
      ]);
      forgetById.mockResolvedValue(true);

      render(<MemoryPanel workspaceRoot="/workspace" />);

      await waitFor(() => {
        expect(screen.getByText('vite with the tauri plugin')).toBeInTheDocument();
      });

      // jsdom has no window.confirm — stub the destructive confirm gate.
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      try {
        act(() => {
          screen.getByRole('button', { name: /forget: build uses/i }).click();
        });

        await waitFor(() => {
          expect(forgetById).toHaveBeenCalledWith('f1');
        });
      } finally {
        confirmSpy.mockRestore();
      }
    });

    it('reloads when the agent emits a memory change mid-run', async () => {
      readWorkspaceFile.mockResolvedValue('');
      recallAll.mockResolvedValue([]);

      render(<MemoryPanel workspaceRoot="/workspace" />);
      await waitFor(() => expect(recallAll).toHaveBeenCalled());

      recallAll.mockResolvedValue([
        {
          id: 'f2',
          entity: 'user',
          relation: 'prefers',
          observation: 'tabs over spaces',
          tags: [],
          timestamp: '2026-07-30T11:00:00.000Z',
        },
      ]);

      act(() => {
        emitMemoryChange();
      });

      await waitFor(() => {
        expect(screen.getByText('tabs over spaces')).toBeInTheDocument();
      });
    });
  });
});
