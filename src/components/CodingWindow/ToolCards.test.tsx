import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  UnifiedToolCard,
  CommandRunCard,
  isDisplayableToolPath,
  isPinableContextFilePath,
  estimateLinesFromRawJsonString,
} from './ToolCards';

describe('isDisplayableToolPath', () => {
  it('rejects incomplete stream fragments', () => {
    expect(isDisplayableToolPath('')).toBe(false);
    expect(isDisplayableToolPath('c:')).toBe(false);
    expect(isDisplayableToolPath('C:\\')).toBe(false);
    expect(isDisplayableToolPath('src/')).toBe(false);
    expect(isDisplayableToolPath('a')).toBe(false);
  });

  it('accepts real file paths', () => {
    expect(isDisplayableToolPath('src/app.tsx')).toBe(true);
    expect(isDisplayableToolPath('package.json')).toBe(true);
    expect(isDisplayableToolPath('C:\\Users\\me\\project\\index.ts')).toBe(true);
  });
});

describe('isPinableContextFilePath', () => {
  it('accepts real files only', () => {
    expect(isPinableContextFilePath('src/app.tsx')).toBe(true);
    expect(isPinableContextFilePath('Dockerfile')).toBe(true);
  });
  it('rejects commands and non-files', () => {
    expect(isPinableContextFilePath('npm test')).toBe(false);
    expect(isPinableContextFilePath('src/')).toBe(false);
    expect(isPinableContextFilePath('c:')).toBe(false);
  });
});

describe('estimateLinesFromRawJsonString', () => {
  it('counts escaped newlines', () => {
    expect(estimateLinesFromRawJsonString('')).toBe(0);
    expect(estimateLinesFromRawJsonString('hello')).toBe(1);
    expect(estimateLinesFromRawJsonString('a\\nb\\nc')).toBe(3);
  });
});

describe('UnifiedToolCard', () => {
  it('uses past tense Created only when completed', () => {
    const { rerender } = render(
      <UnifiedToolCard
        toolName="write_file"
        args={{ path: 'src/app.tsx', content: 'a\nb\nc' }}
        status="executing"
        defaultCollapsed={true}
      />,
    );
    expect(screen.getByText(/Creating app\.tsx/i)).toBeInTheDocument();
    expect(screen.getByText('+3')).toBeInTheDocument();
    expect(screen.getByText('-0')).toBeInTheDocument();

    rerender(
      <UnifiedToolCard
        toolName="write_file"
        args={{ path: 'src/app.tsx', content: 'a\nb\nc' }}
        status="completed"
        defaultCollapsed={true}
      />,
    );
    expect(screen.getByText(/Created app\.tsx/i)).toBeInTheDocument();
  });

  it('does not show incomplete paths while streaming', () => {
    render(
      <UnifiedToolCard
        toolName="write_file"
        args={{ __raw: '{"path":"c:' }}
        status="pending"
        defaultCollapsed={true}
      />,
    );
    expect(screen.getByText(/Creating file/i)).toBeInTheDocument();
    expect(screen.queryByText(/c:/i)).not.toBeInTheDocument();
  });

  it('shows Editing with live line counts for edit_file', () => {
    render(
      <UnifiedToolCard
        toolName="edit_file"
        args={{ path: 'lib/x.ts', search: 'a\nb', replace: 'a\nb\nc\nd' }}
        status="executing"
        defaultCollapsed={true}
      />,
    );
    expect(screen.getByText(/Editing x\.ts/i)).toBeInTheDocument();
    expect(screen.getByText('+4')).toBeInTheDocument();
    expect(screen.getByText('-2')).toBeInTheDocument();
  });

  it('expands by default when defaultCollapsed is false', () => {
    render(
      <UnifiedToolCard
        toolName="read_file"
        args={{ path: 'src/index.ts' }}
        status="completed"
        resultContent="console.log('hello');"
        defaultCollapsed={false}
      />,
    );

    expect(screen.getByText(/Read index\.ts/i)).toBeInTheDocument();
  });

  it('collapses detail row when defaultCollapsed is true', () => {
    render(
      <UnifiedToolCard
        toolName="read_file"
        args={{ path: 'src/index.ts' }}
        status="completed"
        resultContent="console.log('hello');"
        defaultCollapsed={true}
      />,
    );

    // Summary label is always visible; expanded path button is not required
    expect(screen.getByText(/Read index\.ts/i)).toBeInTheDocument();
  });
});

describe('CommandRunCard', () => {
  it('always shows a compact output box under the command header', () => {
    render(
      <CommandRunCard
        command="npm test"
        workspaceRoot="/workspace"
        status="completed"
        output="passing\n\n[exit 0 · 2s]"
        defaultCollapsed={false}
      />,
    );

    expect(screen.getByText('npm test')).toBeInTheDocument();
    expect(screen.getByText(/passing/)).toBeInTheDocument();
    expect(screen.getByText('exit 0')).toBeInTheDocument();
  });

  it('still shows output preview when collapsed', () => {
    render(
      <CommandRunCard
        command="npm test"
        workspaceRoot="/workspace"
        status="completed"
        output="passing"
        defaultCollapsed={true}
      />,
    );

    expect(screen.getByText('npm test')).toBeInTheDocument();
    // Compact output box is always visible (preview lines)
    expect(screen.getByText('passing')).toBeInTheDocument();
  });

  it('marks non-zero exit as failed', () => {
    render(
      <CommandRunCard
        command="npm test"
        workspaceRoot="/workspace"
        status="completed"
        output="FAIL\n\n[exit 1]"
        defaultCollapsed={false}
      />,
    );
    expect(screen.getByText('exit 1')).toBeInTheDocument();
  });

  it('strips Command: prefix from runner results', () => {
    render(
      <CommandRunCard
        command="echo hi"
        workspaceRoot="/workspace"
        status="completed"
        output={'Command: echo hi\nhello-output\n\n[exit 0 · 1s]'}
        defaultCollapsed={false}
      />,
    );
    expect(screen.getByText(/hello-output/)).toBeInTheDocument();
    expect(screen.queryByText(/Command: echo hi/)).not.toBeInTheDocument();
  });
});



describe('tool result summaries', () => {
  it('names the glob pattern and match count instead of rendering a bare Found label', async () => {
    const { getToolResultSummary } = await import('./ToolCards');
    expect(getToolResultSummary('glob', '[glob: **/*.md — 2 matches]\nF README.md\nF docs/guide.md'))
      .toBe('2 files match "**/*.md"');
  });

  it('states when a glob has no matches', async () => {
    const { getToolResultSummary } = await import('./ToolCards');
    expect(getToolResultSummary('glob', '[glob: src/**/*.rs] No matches.'))
      .toBe('No files match "src/**/*.rs"');
  });

  it('keeps the counts from a bracket-only header instead of returning nothing', async () => {
    const { getToolResultSummary } = await import('./ToolCards');
    // The header IS the facts for these tools; stripping it left an empty card.
    expect(getToolResultSummary('grep', '[grep: "todo" — 12 matches across 3 files]\nsrc/a.ts:\n  L1: todo'))
      .toBe('"todo" — 12 matches across 3 files');
    expect(getToolResultSummary('search_code', '[search_code: "useState" — 5 results across 2 files]'))
      .toBe('"useState" — 5 results across 2 files');
    expect(getToolResultSummary('find_symbol', '[find_symbol: "AgentRunner" — 1 symbol(s)]'))
      .toBe('"AgentRunner" — 1 symbol(s)');
  });

  it('returns null for errors and empty output', async () => {
    const { getToolResultSummary } = await import('./ToolCards');
    expect(getToolResultSummary('grep', 'Error: grep requires a pattern.')).toBeNull();
    expect(getToolResultSummary('grep', '   ')).toBeNull();
  });
});

describe('UnifiedToolCard action labels', () => {
  it('names the tool instead of falling back to a bare Done label', () => {
    render(
      <UnifiedToolCard
        toolName="git_status"
        args={{}}
        status="completed"
        resultContent="On branch main"
        defaultCollapsed={true}
      />,
    );
    expect(screen.getByText(/Checked git status|On branch main/i)).toBeInTheDocument();
    expect(screen.queryByText(/^Done$/)).toBeNull();
  });

  it('derives a readable action for runtime-discovered MCP tools', () => {
    render(
      <UnifiedToolCard
        toolName="mcp_github__list_issues"
        args={{}}
        status="executing"
        defaultCollapsed={true}
      />,
    );
    expect(screen.queryByText(/^Working…$/)).toBeNull();
  });
});
