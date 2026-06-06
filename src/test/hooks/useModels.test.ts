import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useModels } from '../../hooks/useModels';
import * as tauri from '../../lib/tauri';
import { useAppStore } from '../../store/appStore';

vi.mock('../../lib/tauri', () => ({
  listModels: vi.fn(),
}));

const mockModels = [
  { name: 'llama2:7b', size: 3825819519, modified_at: '2024-01-01' },
  { name: 'mistral:7b', size: 4109865159, modified_at: '2024-01-01' },
];

describe('useModels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ installedModels: [] });
  });

  it('fetches models on mount', async () => {
    vi.mocked(tauri.listModels).mockResolvedValue(mockModels as any);

    const { result } = renderHook(() => useModels());

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.installedModels).toEqual(mockModels);
    expect(tauri.listModels).toHaveBeenCalled();
  });

  it('handles fetch error', async () => {
    vi.mocked(tauri.listModels).mockRejectedValue(new Error('Failed to fetch'));

    const { result } = renderHook(() => useModels());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeTruthy();
    expect(result.current.installedModels).toEqual([]);
  });

  it('refreshes models when refreshModels is called', async () => {
    vi.mocked(tauri.listModels).mockResolvedValue(mockModels as any);

    const { result } = renderHook(() => useModels());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    vi.mocked(tauri.listModels).mockClear();

    await result.current.refreshModels();

    expect(tauri.listModels).toHaveBeenCalled();
  });
});
