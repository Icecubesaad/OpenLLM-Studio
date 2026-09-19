import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
});
