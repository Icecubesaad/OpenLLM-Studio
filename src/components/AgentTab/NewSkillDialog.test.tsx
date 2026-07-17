import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { NewSkillDialog } from './NewSkillDialog';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>(
    '../../lib/coding/tauri',
  );
  return {
    ...actual,
    writeWorkspaceFile: vi.fn(),
    createGlobalSkill: vi.fn(),
  };
});

const writeWorkspaceFile = vi.mocked(tauri.writeWorkspaceFile);
const createGlobalSkill = vi.mocked(tauri.createGlobalSkill);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  writeWorkspaceFile.mockReset();
  writeWorkspaceFile.mockResolvedValue(undefined);
  createGlobalSkill.mockReset();
  createGlobalSkill.mockResolvedValue('api-conventions');
});

afterEach(() => {
  vi.useRealTimers();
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
    expect(createGlobalSkill).not.toHaveBeenCalled();
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
  });

  it('creates a global skill by default', async () => {
    const onClose = vi.fn();
    const onCreated = vi.fn();
    render(
      <NewSkillDialog
        workspaceRoot="/workspace"
        open
        onClose={onClose}
        onCreated={onCreated}
        defaultScope="global"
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
      expect(createGlobalSkill).toHaveBeenCalledWith(
        'api-conventions',
        'API Conventions',
        'How to write HTTP handlers.',
        expect.stringContaining('name: API Conventions'),
      );
    });
    expect(onCreated).toHaveBeenCalledWith('api-conventions', 'global');
    expect(await screen.findByText(/skill "api-conventions" created/i)).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('writes project skill when scope is project', async () => {
    const onCreated = vi.fn();
    render(
      <NewSkillDialog
        workspaceRoot="/workspace"
        open
        onClose={() => {}}
        onCreated={onCreated}
        defaultScope="project"
      />,
    );

    act(() => {
      fireEvent.change(screen.getByPlaceholderText(/e.g. api-conventions/i), {
        target: { value: 'api-conventions' },
      });
    });
    act(() => {
      screen.getByRole('button', { name: /create skill/i }).click();
    });

    await waitFor(() => {
      expect(writeWorkspaceFile).toHaveBeenCalledWith(
        '.openllm/skills/api-conventions/SKILL.md',
        expect.any(String),
        '/workspace',
      );
    });
    expect(onCreated).toHaveBeenCalledWith('api-conventions', 'project');
  });

  it('surfaces write errors instead of closing', async () => {
    createGlobalSkill.mockRejectedValue(new Error('disk full'));
    const onClose = vi.fn();
    render(
      <NewSkillDialog workspaceRoot="/workspace" open onClose={onClose} defaultScope="global" />,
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
