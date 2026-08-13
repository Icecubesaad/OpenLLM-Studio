import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RewindPanel } from './RewindPanel';
import type { RewindPoint } from '../../lib/coding/rewindStore';
import type { Checkpoint } from '../../lib/coding/checkpoint';

function makePoint(overrides: Partial<RewindPoint> = {}): RewindPoint {
  const checkpoint: Checkpoint = {
    type: 'git',
    stashRef: 'ref-1',
    message: 'snapshot',
    timestamp: '2026-01-02T03:04:05.000Z',
  };
  return {
    id: 'rw-1',
    sessionId: 'session-1',
    messageIndex: 3,
    label: 'Add login flow',
    timestamp: '2026-01-02T03:04:05.000Z',
    checkpoint,
    ...overrides,
  };
}

describe('RewindPanel', () => {
  it('shows an empty state with a snapshot action when there are no points', () => {
    const onCreate = vi.fn();
    render(<RewindPanel rewindPoints={[]} onRewindTo={vi.fn()} onCreateCheckpoint={onCreate} />);
    expect(screen.getByText(/No checkpoints yet/i)).toBeTruthy();
    expect(screen.getByText(/Snapshot current state/i)).toBeTruthy();
  });

  it('lists rewind points with labels and timestamps', () => {
    render(
      <RewindPanel
        rewindPoints={[makePoint({ label: 'Add login flow' }), makePoint({ id: 'rw-2', label: 'Fix tests' })]}
        onRewindTo={vi.fn()}
      />,
    );
    expect(screen.getByText('Add login flow')).toBeTruthy();
    expect(screen.getByText('Fix tests')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /rewind/i }).length).toBe(2);
  });

  it('requires confirmation before rewinding', async () => {
    const user = userEvent.setup();
    const onRewind = vi.fn();
    render(
      <RewindPanel
        rewindPoints={[makePoint()]}
        onRewindTo={onRewind}
      />,
    );
    await user.click(screen.getByRole('button', { name: /rewind/i }));
    // Not yet applied — confirmation prompt must be acknowledged.
    expect(onRewind).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /confirm/i }));
    expect(onRewind).toHaveBeenCalledWith('rw-1');
  });

  it('cancels the confirmation and does not rewind', async () => {
    const user = userEvent.setup();
    const onRewind = vi.fn();
    render(<RewindPanel rewindPoints={[makePoint()]} onRewindTo={onRewind} />);
    await user.click(screen.getByRole('button', { name: /rewind/i }));
    await user.click(screen.getByRole('button', { name: /cancel/i }));
    expect(onRewind).not.toHaveBeenCalled();
  });
});
