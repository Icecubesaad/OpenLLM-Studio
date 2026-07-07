import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UnifiedToolCard, CommandRunCard } from './ToolCards';

describe('UnifiedToolCard', () => {
  it('expands by default when defaultCollapsed is false', () => {
    render(
      <UnifiedToolCard
        toolName="read_file"
        args={{ path: 'src/index.ts' }}
        status="completed"
        resultContent="console.log('hello');"
        defaultCollapsed={false}
      />
    );

    expect(screen.getByText('Read a file')).toBeInTheDocument();
    expect(screen.getByText('index.ts')).toBeInTheDocument();
  });

  it('collapses by default when defaultCollapsed is true', () => {
    render(
      <UnifiedToolCard
        toolName="read_file"
        args={{ path: 'src/index.ts' }}
        status="completed"
        resultContent="console.log('hello');"
        defaultCollapsed={true}
      />
    );

    expect(screen.getByText('Read a file')).toBeInTheDocument();
    expect(screen.queryByText('index.ts')).not.toBeInTheDocument();
  });
});

describe('CommandRunCard', () => {
  it('expands by default when defaultCollapsed is false', () => {
    render(
      <CommandRunCard
        command="npm test"
        workspaceRoot="/workspace"
        status="completed"
        output="passing"
        defaultCollapsed={false}
      />
    );

    expect(screen.getByText('npm test')).toBeInTheDocument();
    expect(screen.getByText('passing')).toBeInTheDocument();
  });

  it('collapses by default when defaultCollapsed is true', () => {
    render(
      <CommandRunCard
        command="npm test"
        workspaceRoot="/workspace"
        status="completed"
        output="passing"
        defaultCollapsed={true}
      />
    );

    expect(screen.getByText('npm test')).toBeInTheDocument();
    expect(screen.queryByText('passing')).not.toBeInTheDocument();
  });
});
