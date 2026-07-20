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

const readWorkspaceFile = vi.mocked(tauri.readWorkspaceFile);
const writeWorkspaceFile = vi.mocked(tauri.writeWorkspaceFile);

beforeEach(() => {
  readWorkspaceFile.mockReset();
  writeWorkspaceFile.mockReset();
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

    expect(screen.getByText('Project memory')).toBeInTheDocument();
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
});
