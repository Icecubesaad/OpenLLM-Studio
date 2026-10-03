import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ApprovalDialog } from './ApprovalDialog';

describe('ApprovalDialog', () => {
  it('shows the proposed file content instead of only an opaque tool token', () => {
    render(
      <ApprovalDialog
        request={{
          id: 'approval-1',
          tier: 'workspace-write',
          title: 'Approve write file',
          description: 'Nothing has been written yet.',
          command: '__TOOL__write_file',
          displayCommand: 'write file src/app.ts',
          preview: {
            kind: 'content',
            path: 'src/app.ts',
            content: 'export const answer = 42;',
          },
        }}
        onResolve={vi.fn()}
      />,
    );

    expect(screen.getByText('export const answer = 42;')).toBeInTheDocument();
    expect(screen.getByText(/Proposed change · src\/app\.ts/)).toBeInTheDocument();
    expect(screen.queryByText('__TOOL__write_file')).not.toBeInTheDocument();
  });

  it('renders search and replacement text as a visible diff', () => {
    render(
      <ApprovalDialog
        request={{
          id: 'approval-2',
          tier: 'workspace-write',
          title: 'Approve edit file',
          description: 'Review the replacement.',
          command: '__TOOL__edit_file',
          preview: {
            kind: 'replacement',
            path: 'src/app.ts',
            before: 'const enabled = false;',
            after: 'const enabled = true;',
          },
        }}
        onResolve={vi.fn()}
      />,
    );

    expect(screen.getByText(/- const enabled = false;/)).toBeInTheDocument();
    expect(screen.getByText(/\+ const enabled = true;/)).toBeInTheDocument();
  });

  it('states what the action does in plain words', () => {
    render(
      <ApprovalDialog
        request={{ id: 'a3', tier: 'network', title: 'Fetch page', description: 'Wants to fetch a URL.' }}
        onResolve={vi.fn()}
      />,
    );
    expect(screen.getByText(/Data leaves this machine/)).toBeInTheDocument();
  });

  it('allows once on Ctrl+Enter and denies on Escape', () => {
    const onResolve = vi.fn();
    render(
      <ApprovalDialog
        request={{ id: 'a4', tier: 'workspace-write', title: 'Edit', description: 'Edit a file.' }}
        onResolve={onResolve}
      />,
    );
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true });
    expect(onResolve).toHaveBeenLastCalledWith('allow');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onResolve).toHaveBeenLastCalledWith('deny');
  });

  it('never allows a dangerous action from the keyboard shortcut', () => {
    const onResolve = vi.fn();
    render(
      <ApprovalDialog
        request={{ id: 'a5', tier: 'dangerous', title: 'Run', description: 'Delete things.', command: 'rm -rf build' }}
        onResolve={onResolve}
      />,
    );
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true });
    expect(onResolve).not.toHaveBeenCalled();
  });

  it('ignores Escape while the user is typing in a field', () => {
    const onResolve = vi.fn();
    render(
      <>
        <input aria-label="draft" />
        <ApprovalDialog
          request={{ id: 'a6', tier: 'workspace-write', title: 'Edit', description: 'Edit a file.' }}
          onResolve={onResolve}
        />
      </>,
    );
    fireEvent.keyDown(screen.getByLabelText('draft'), { key: 'Escape' });
    expect(onResolve).not.toHaveBeenCalled();
  });
});
