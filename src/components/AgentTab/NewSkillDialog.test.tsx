import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { NewSkillDialog } from './NewSkillDialog';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>(
    '../../lib/coding/tauri',
  );
  return {
    ...actual,
    createWorkspaceDirectory: vi.fn(),
    writeWorkspaceFile: vi.fn(),
  };
});

const createWorkspaceDirectory = vi.mocked(tauri.createWorkspaceDirectory);
const writeWorkspaceFile = vi.mocked(tauri.writeWorkspaceFile);

beforeEach(() => {
  createWorkspaceDirectory.mockReset();
  writeWorkspaceFile.mockReset();
  createWorkspaceDirectory.mockResolvedValue(undefined);
  writeWorkspaceFile.mockResolvedValue(undefined);
});

describe('NewSkillDialog', () => {
  it('does not render when closed', () => {
    render(
      <NewSkillDialog workspaceRoot="/workspace" open={false} onClose={() => {}} />,
    );
    expect(screen.queryByText('New skill')).not.toBeInTheDocument();
  });

  it('requires an id or name before creating', async () => {
    render(<NewSkillDialog workspaceRoot="/workspace" open onClose={() => {}} />);
    act(() => {
      screen.getByRole('button', { name: /create skill/i }).click();
    });
    expect(await screen.findByText(/enter a skill id or name/i)).toBeInTheDocument();
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
  });

  it('writes a SKILL.md template under .openllm/skills/<slug>/ on create', async () => {
    const onClose = vi.fn();
    const onCreated = vi.fn();
    render(
      <NewSkillDialog
        workspaceRoot="/workspace"
        open
        onClose={onClose}
        onCreated={onCreated}
      />,
    );

    act(() => {
      fireEvent.change(screen.getByPlaceholderText(/e.g. api-conventions/i), {
        target: { value: 'api-conventions' },
      });
      fireEvent.change(screen.getByPlaceholderText(/e.g. API Conventions/i), {
        target: { value: 'API Conventions' },
      });
      fireEvent.change(
        screen.getByPlaceholderText(/what should the agent do/i),
        { target: { value: 'How to write HTTP handlers.' } },
      );
    });

    act(() => {
      screen.getByRole('button', { name: /create skill/i }).click();
    });

    await waitFor(() => {
      expect(createWorkspaceDirectory).toHaveBeenCalledWith(
        '.openllm/skills/api-conventions',
        '/workspace',
      );
    });
    expect(writeWorkspaceFile).toHaveBeenCalledWith(
      '.openllm/skills/api-conventions/SKILL.md',
      expect.stringContaining('name: API Conventions'),
      '/workspace',
    );
    expect(writeWorkspaceFile.mock.calls[0][1]).toContain(
      'description: How to write HTTP handlers.',
    );
    expect(onCreated).toHaveBeenCalledWith('api-conventions');
    expect(onClose).toHaveBeenCalled();
  });

  it('derives the slug from the name when id is empty', async () => {
    render(<NewSkillDialog workspaceRoot="/workspace" open onClose={() => {}} />);
    act(() => {
      fireEvent.change(screen.getByPlaceholderText(/e.g. API Conventions/i), {
        target: { value: 'API Conventions!' },
      });
    });
    act(() => {
      screen.getByRole('button', { name: /create skill/i }).click();
    });
    await waitFor(() => {
      expect(createWorkspaceDirectory).toHaveBeenCalledWith(
        '.openllm/skills/api-conventions',
        '/workspace',
      );
    });
  });

  it('surfaces write errors instead of closing', async () => {
    writeWorkspaceFile.mockRejectedValue(new Error('disk full'));
    const onClose = vi.fn();
    render(
      <NewSkillDialog workspaceRoot="/workspace" open onClose={onClose} />,
    );
    act(() => {
      fireEvent.change(screen.getByPlaceholderText(/e.g. api-conventions/i), {
        target: { value: 'boom' },
      });
    });
    act(() => {
      screen.getByRole('button', { name: /create skill/i }).click();
    });
    expect(await screen.findByText(/disk full/i)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
