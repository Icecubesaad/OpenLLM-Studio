import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AddWorkerModal } from './AddWorkerModal';
import type { ClusterWorker } from '../../lib/types';

const mockDiscoverClusterWorkers = vi.fn();
const mockAddClusterWorkerByIp = vi.fn();
const mockListClusterWorkers = vi.fn();
const mockSetClipboardText = vi.fn();

vi.mock('../../lib/tauri', () => ({
  discoverClusterWorkers: (...args: unknown[]) => mockDiscoverClusterWorkers(...args),
  addClusterWorkerByIp: (...args: unknown[]) => mockAddClusterWorkerByIp(...args),
  listClusterWorkers: (...args: unknown[]) => mockListClusterWorkers(...args),
  setClipboardText: (...args: unknown[]) => mockSetClipboardText(...args),
}));

const discoveredWorker: ClusterWorker = {
  id: 'discovered-1',
  host: '192.168.1.50',
  port: 11435,
  os: 'Linux',
  gpuBackend: 'nvidia',
  vramTotalGb: 24,
  vramFreeGb: 18,
  status: 'online',
  loadedModels: [],
};

function renderModal(props: Partial<React.ComponentProps<typeof AddWorkerModal>> = {}) {
  const onClose = vi.fn();
  const onAdded = vi.fn();
  const utils = render(
    <AddWorkerModal isOpen={true} onClose={onClose} onAdded={onAdded} {...props} />
  );
  return { ...utils, onClose, onAdded };
}

describe('AddWorkerModal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockDiscoverClusterWorkers.mockResolvedValue([]);
    mockAddClusterWorkerByIp.mockResolvedValue({
      worker: discoveredWorker,
      authToken: 'test-token-123',
    });
    mockListClusterWorkers.mockResolvedValue([discoveredWorker]);
    mockSetClipboardText.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('renders discover tab by default', async () => {
    renderModal();
    expect(screen.getByRole('button', { name: /discover/i })).toHaveAttribute(
      'class',
      expect.stringContaining('bg-[#C15F3C]')
    );
    await waitFor(() => {
      expect(mockDiscoverClusterWorkers).toHaveBeenCalledTimes(1);
    });
  });

  it('lists discovered workers with add buttons', async () => {
    mockDiscoverClusterWorkers.mockResolvedValue([discoveredWorker]);
    renderModal();

    await waitFor(() => {
      expect(screen.getByText('192.168.1.50:11435')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /add/i })).toBeInTheDocument();
  });

  it('shows loading state while discovering', async () => {
    mockDiscoverClusterWorkers.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 5000))
    );
    renderModal();

    expect(screen.getByText(/discovering workers/i)).toBeInTheDocument();
  });

  it('refreshes discovery when refresh is clicked', async () => {
    renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalledTimes(2));
  });

  it('switches to manual tab and validates host and port', async () => {
    renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /manual/i }));
    fireEvent.click(screen.getByRole('button', { name: /add worker/i }));

    await waitFor(() => {
      expect(screen.getByText(/host is required/i)).toBeInTheDocument();
    });
  });

  it('calls addClusterWorkerByIp with manual input', async () => {
    renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /manual/i }));
    fireEvent.change(screen.getByLabelText(/host/i), {
      target: { value: '10.0.0.5' },
    });
    fireEvent.change(screen.getByLabelText(/port/i), {
      target: { value: '11436' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add worker/i }));

    await waitFor(() => {
      expect(mockAddClusterWorkerByIp).toHaveBeenCalledWith(
        expect.objectContaining({
          host: '10.0.0.5',
          port: 11436,
        })
      );
    });
  });

  it('shows waiting state after initiating add', async () => {
    mockAddClusterWorkerByIp.mockResolvedValue({
      worker: discoveredWorker,
      authToken: 'token',
    });
    renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /manual/i }));
    fireEvent.change(screen.getByLabelText(/host/i), {
      target: { value: '10.0.0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add worker/i }));

    await waitFor(() => {
      expect(screen.getByText(/waiting for worker to connect/i)).toBeInTheDocument();
    });
  });

  it('shows connected state when worker comes online', async () => {
    const onlineWorker: ClusterWorker = { ...discoveredWorker, host: '10.0.0.5', port: 11435 };
    mockAddClusterWorkerByIp.mockResolvedValue({
      worker: onlineWorker,
      authToken: 'online-token',
    });
    mockListClusterWorkers.mockResolvedValue([onlineWorker]);

    renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /manual/i }));
    fireEvent.change(screen.getByLabelText(/host/i), {
      target: { value: '10.0.0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add worker/i }));

    await waitFor(() => {
      expect(screen.getByText(/waiting for worker to connect/i)).toBeInTheDocument();
    });

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    await waitFor(() => {
      expect(screen.getByText(/worker connected/i)).toBeInTheDocument();
    });
    expect(screen.getByText('10.0.0.5:11435')).toBeInTheDocument();
  });

  it('calls onAdded when worker connects', async () => {
    const onlineWorker: ClusterWorker = { ...discoveredWorker, host: '10.0.0.5', port: 11435 };
    mockAddClusterWorkerByIp.mockResolvedValue({
      worker: onlineWorker,
      authToken: 'online-token',
    });
    mockListClusterWorkers.mockResolvedValue([onlineWorker]);

    const { onAdded } = renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /manual/i }));
    fireEvent.change(screen.getByLabelText(/host/i), {
      target: { value: '10.0.0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add worker/i }));

    await waitFor(() => {
      expect(screen.getByText(/waiting for worker to connect/i)).toBeInTheDocument();
    });

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(onlineWorker);
    });
  });

  it('copies auth token to clipboard', async () => {
    const onlineWorker: ClusterWorker = { ...discoveredWorker, host: '10.0.0.5', port: 11435 };
    mockAddClusterWorkerByIp.mockResolvedValue({
      worker: onlineWorker,
      authToken: 'copy-me',
    });
    mockListClusterWorkers.mockResolvedValue([onlineWorker]);

    renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /manual/i }));
    fireEvent.change(screen.getByLabelText(/host/i), {
      target: { value: '10.0.0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add worker/i }));

    await waitFor(() => {
      expect(screen.getByText(/waiting for worker to connect/i)).toBeInTheDocument();
    });

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    await waitFor(() => {
      expect(screen.getByText(/worker connected/i)).toBeInTheDocument();
    });

    const copyButtons = screen.getAllByRole('button', { name: /copy/i });
    fireEvent.click(copyButtons[0]);

    await waitFor(() => {
      expect(mockSetClipboardText).toHaveBeenCalledWith('copy-me');
    });
  });

  it('closes when close button is clicked', async () => {
    const { onClose } = renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalled();
  });

  it('does not render when closed', async () => {
    render(<AddWorkerModal isOpen={false} onClose={vi.fn()} />);
    expect(screen.queryByText(/add worker/i)).not.toBeInTheDocument();
  });

  it('displays installer command for worker node', async () => {
    const onlineWorker: ClusterWorker = { ...discoveredWorker, host: '10.0.0.5', port: 11435 };
    mockAddClusterWorkerByIp.mockResolvedValue({
      worker: onlineWorker,
      authToken: 'install-token',
    });
    mockListClusterWorkers.mockResolvedValue([onlineWorker]);

    renderModal();
    await waitFor(() => expect(mockDiscoverClusterWorkers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /manual/i }));
    fireEvent.change(screen.getByLabelText(/host/i), {
      target: { value: '10.0.0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add worker/i }));

    await waitFor(() => {
      expect(screen.getByText(/waiting for worker to connect/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/^installer command$/i)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    await waitFor(() => {
      expect(screen.getByText(/install-rpc-worker/i)).toBeInTheDocument();
    });
  });
});
