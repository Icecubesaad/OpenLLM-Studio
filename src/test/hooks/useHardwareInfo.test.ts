import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useHardwareInfo } from '../../hooks/useHardwareInfo';
import * as tauri from '../../lib/tauri';
import { useAppStore } from '../../store/appStore';

vi.mock('../../lib/tauri', () => ({
  detectHardware: vi.fn(),
}));

const mockHardware = {
  gpu_name: 'NVIDIA RTX 3080',
  gpu_backend: 'cuda',
  vram_gb: 10,
  ram_gb: 16,
  cpu_cores: 8,
  selected_gpu_name: 'NVIDIA RTX 3080',
  available_gpus: [
    {
      name: 'NVIDIA RTX 3080',
      backend: 'cuda',
      vram_gb: 10,
      is_shared_memory: false,
    },
  ],
};

describe('useHardwareInfo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset store so the !hardwareInfo guard in useEffect re-triggers detect
    useAppStore.setState({ hardwareInfo: null });
  });

  it('detects hardware on mount', async () => {
    vi.mocked(tauri.detectHardware).mockResolvedValue(mockHardware as any);

    const { result } = renderHook(() => useHardwareInfo());

    expect(result.current.isDetecting).toBe(true);

    await waitFor(() => {
      expect(result.current.isDetecting).toBe(false);
    });

    expect(result.current.hardwareInfo).toEqual(mockHardware);
    expect(tauri.detectHardware).toHaveBeenCalled();
  });

  it('handles detection error with a CPU-only fallback', async () => {
    vi.mocked(tauri.detectHardware).mockRejectedValue(new Error('Detection failed'));

    const { result } = renderHook(() => useHardwareInfo());

    await waitFor(() => {
      expect(result.current.isDetecting).toBe(false);
    });

    expect(result.current.error).toBe('Detection failed');
    // The hook intentionally populates a CPU-only fallback so the UI
    // still has something to render when detection fails.
    expect(result.current.hardwareInfo).toBeTruthy();
    expect(result.current.hardwareInfo?.gpu_backend).toBe('cpu_only');
    expect(result.current.hardwareInfo?.vram_gb).toBe(0);
  });

  it('redetects hardware when redetect is called', async () => {
    vi.mocked(tauri.detectHardware).mockResolvedValue(mockHardware as any);

    const { result } = renderHook(() => useHardwareInfo());

    await waitFor(() => {
      expect(result.current.isDetecting).toBe(false);
    });

    vi.mocked(tauri.detectHardware).mockClear();

    await result.current.redetect();

    expect(tauri.detectHardware).toHaveBeenCalled();
  });
});
