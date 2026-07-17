import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { RulesPanel } from './RulesPanel';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>('../../lib/coding/tauri');
  return {
    ...actual,
    readWorkspaceFile: vi.fn(),
    listWorkspaceFiles: vi.fn(),
  };
});

const readWorkspaceFile = vi.mocked(tauri.readWorkspaceFile);
const listWorkspaceFiles = vi.mocked(tauri.listWorkspaceFiles);

function setupEmpty() {
  listWorkspaceFiles.mockResolvedValue([]);
  readWorkspaceFile.mockRejectedValue(new Error('not found'));
}

beforeEach(() => {
  readWorkspaceFile.mockReset();
  listWorkspaceFiles.mockReset();
});

describe('RulesPanel', () => {
  it('shows a loading state initially', () => {
    listWorkspaceFiles.mockImplementation(() => new Promise(() => {}));
    render(<RulesPanel workspaceRoot="/workspace" />);

    expect(screen.getByText('Loading rules…')).toBeInTheDocument();
  });

  it('renders an empty state when no rule files exist', async () => {
    setupEmpty();
    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('No rules found.')).toBeInTheDocument();
    });
  });

  it('renders rules from .kimchi/rules/*.md and displays their content', async () => {
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.kimchi/rules') {
        return [
          { name: 'api.md', path: 'api.md', type: 'file' as const },
          { name: 'style.md', path: 'style.md', type: 'file' as const },
        ];
      }
      return [];
    });
    readWorkspaceFile.mockImplementation(async (path) => {
      if (path === '.kimchi/rules/api.md') return '# API Rules\nValidate inputs.';
      if (path === '.kimchi/rules/style.md') return '# Style Guide\nUse semicolons.';
      throw new Error('not found');
    });

    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getAllByText('API Rules').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('Style Guide')).toBeInTheDocument();
    expect(screen.getByText(/Validate inputs/)).toBeInTheDocument();
  });

  it('discovers root rule files (.cursorrules and .clauderules)', async () => {
    listWorkspaceFiles.mockResolvedValue([]);
    readWorkspaceFile.mockImplementation(async (path) => {
      if (path === '.cursorrules') return '# Cursor Rules\nUse TypeScript.';
      if (path === '.clauderules') return '# Claude Rules\nBe concise.';
      throw new Error('not found');
    });

    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getAllByText('Cursor Rules').length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText('Claude Rules').length).toBeGreaterThan(0);
  });

  it('switches the preview when a different rule is selected', async () => {
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.kimchi/rules') {
        return [
          { name: 'a.md', path: 'a.md', type: 'file' as const },
          { name: 'b.md', path: 'b.md', type: 'file' as const },
        ];
      }
      return [];
    });
    readWorkspaceFile.mockImplementation(async (path) => {
      if (path === '.kimchi/rules/a.md') return '# Rule A\nContent A.';
      if (path === '.kimchi/rules/b.md') return '# Rule B\nContent B.';
      throw new Error('not found');
    });

    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getAllByText('Rule A').length).toBeGreaterThan(0);
    });

    act(() => {
      screen.getByText('Rule B').click();
    });

    await waitFor(() => {
      expect(screen.getByText(/Content B/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Content A/)).not.toBeInTheDocument();
  });

  it('falls back to the filename when no heading is present', async () => {
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.kimchi/rules') {
        return [{ name: 'untitled.md', path: 'untitled.md', type: 'file' as const }];
      }
      return [];
    });
    readWorkspaceFile.mockResolvedValue('No heading here.');

    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('untitled')).toBeInTheDocument();
    });
  });

  it('calls onSelectRule when a rule is selected', async () => {
    const onSelectRule = vi.fn();
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.kimchi/rules') {
        return [{ name: 'api.md', path: 'api.md', type: 'file' as const }];
      }
      return [];
    });
    readWorkspaceFile.mockResolvedValue('# API Rules\nValidate.');

    render(<RulesPanel workspaceRoot="/workspace" onSelectRule={onSelectRule} />);

    await waitFor(() => {
      expect(screen.getAllByText('API Rules').length).toBeGreaterThan(0);
    });

    act(() => {
      screen.getByTitle('.kimchi/rules/api.md').click();
    });

    expect(onSelectRule).toHaveBeenCalledWith('.kimchi/rules/api.md');
  });

  it('displays an empty state when discovery fails', async () => {
    listWorkspaceFiles.mockRejectedValue(new Error('permission denied'));
    readWorkspaceFile.mockRejectedValue(new Error('not found'));

    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('No rules found.')).toBeInTheDocument();
    });
  });

  it('discovers rules from .cursor/rules/*.md', async () => {
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.cursor/rules') {
        return [{ name: 'frontend.md', path: 'frontend.md', type: 'file' as const }];
      }
      return [];
    });
    readWorkspaceFile.mockImplementation(async (path) => {
      if (path === '.cursor/rules/frontend.md') return '# Frontend Rules\nUse React hooks.';
      throw new Error('not found');
    });

    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getAllByText('Frontend Rules').length).toBeGreaterThan(0);
    });
  });

  it('sorts rules alphabetically across sources', async () => {
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.kimchi/rules') {
        return [{ name: 'zebra.md', path: 'zebra.md', type: 'file' as const }];
      }
      return [];
    });
    readWorkspaceFile.mockImplementation(async (path) => {
      if (path === '.kimchi/rules/zebra.md') return '# Zebra Rules\nLast.';
      if (path === '.cursorrules') return '# Alpha Rules\nFirst.';
      throw new Error('not found');
    });

    render(<RulesPanel workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getAllByText('Alpha Rules').length).toBeGreaterThan(0);
    });

    const buttons = screen.getAllByRole('button');
    const titles = buttons
      .map((btn) => btn.querySelector('div')?.textContent)
      .filter(Boolean);
    expect(titles.indexOf('Alpha Rules')).toBeLessThan(titles.indexOf('Zebra Rules'));
  });

  it('respects the selectedId prop to preselect a rule', async () => {
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.kimchi/rules') {
        return [
          { name: 'a.md', path: 'a.md', type: 'file' as const },
          { name: 'b.md', path: 'b.md', type: 'file' as const },
        ];
      }
      return [];
    });
    readWorkspaceFile.mockImplementation(async (path) => {
      if (path === '.kimchi/rules/a.md') return '# Rule A\nA.';
      if (path === '.kimchi/rules/b.md') return '# Rule B\nB.';
      throw new Error('not found');
    });

    render(<RulesPanel workspaceRoot="/workspace" selectedId=".kimchi/rules/b.md" />);

    await waitFor(() => {
      expect(screen.getAllByText('Rule B').length).toBeGreaterThan(0);
    });
    expect(screen.getByText((content) => content.includes('B.'))).toBeInTheDocument();
  });
});
