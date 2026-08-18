import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ErrorBoundary } from './ErrorBoundary';
import { sendCrashReport } from '../lib/updater';

vi.mock('../lib/updater', () => ({
  sendCrashReport: vi.fn(),
}));

const mockedSendCrashReport = vi.mocked(sendCrashReport);

function Bomb(): React.ReactElement {
  throw new Error('kaboom in Chat');
}

beforeEach(() => {
  mockedSendCrashReport.mockReset();
  // Silence the intentional console.error from componentDidCatch.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('ErrorBoundary crash-report button', () => {
  it('renders a Send report button when a child throws', () => {
    render(
      <ErrorBoundary label="Chat">
        <Bomb />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Something went wrong in Chat')).toBeInTheDocument();
    expect(screen.getByText('Send report')).toBeInTheDocument();
  });

  it('sends a report with the error context on click and shows success', async () => {
    const user = userEvent.setup();
    mockedSendCrashReport.mockResolvedValue({
      ok: true,
      reportId: 'r-1',
      written: true,
      path: 'C:/crash-reports/crash-r-1.json',
      uploaded: false,
      error: null,
    });

    render(
      <ErrorBoundary label="Chat">
        <Bomb />
      </ErrorBoundary>,
    );

    await user.click(screen.getByText('Send report'));
    expect(mockedSendCrashReport).toHaveBeenCalledWith(
      expect.stringContaining('kaboom in Chat'),
    );

    await waitFor(() => {
      expect(screen.getByText('Report sent ✓')).toBeInTheDocument();
    });
  });

  it('shows a failed state without throwing when the sink is down', async () => {
    const user = userEvent.setup();
    mockedSendCrashReport.mockResolvedValue({ ok: false, message: 'sink unreachable' });

    render(
      <ErrorBoundary label="Chat">
        <Bomb />
      </ErrorBoundary>,
    );

    await user.click(screen.getByText('Send report'));
    await waitFor(() => {
      expect(screen.getByText('Report failed — retry')).toBeInTheDocument();
    });
  });
});
