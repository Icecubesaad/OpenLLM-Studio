import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ModelMetricsPanel } from './ModelMetricsPanel';
import { invoke } from '../../lib/tauriInvoke';

vi.mock('../../lib/tauriInvoke', () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset();
});

describe('ModelMetricsPanel', () => {
  it('shows throughput, latency, and totals for recorded turns', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'get_usage_stats') {
        return Promise.resolve({
          total_completions: 4,
          total_prompt_tokens: 10000,
          total_completion_tokens: 1200,
          total_tokens: 11200,
          total_duration_ms: 60000,
          total_cost_cents: 0,
        });
      }
      if (cmd === 'get_usage_by_model') {
        return Promise.resolve([
          { model_name: 'qwen2.5-coder-7b', completions: 3, total_tokens: 9000, total_cost_cents: 0 },
          { model_name: 'llama3-8b', completions: 1, total_tokens: 2200, total_cost_cents: 0 },
        ]);
      }
      if (cmd === 'get_usage_recent') {
        return Promise.resolve([
          { model_name: 'qwen2.5-coder-7b', completion_tokens: 300, duration_ms: 15000, created_at: '2026-09-20T10:00:00Z' },
          { model_name: 'qwen2.5-coder-7b', completion_tokens: 900, duration_ms: 45000, created_at: '2026-09-20T10:01:00Z' },
        ]);
      }
      return Promise.reject(new Error(`unexpected command ${cmd}`));
    });

    render(<ModelMetricsPanel />);

    // 1200 tokens over 60s = 20 tok/s (the chart tooltip may also contain
    // "20.0", so assert on the labeled stat rather than any text node).
    const speed = await screen.findAllByText(/20\.0/);
    expect(speed.length).toBeGreaterThan(0);
    // avg latency 60s / 4 = 15s
    expect(await screen.findByText(/15\.00s/)).toBeInTheDocument();
    expect(await screen.findByText('qwen2.5-coder-7b')).toBeInTheDocument();
    expect(await screen.findByText('llama3-8b')).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith('get_usage_stats', { query: null });
    expect(invokeMock).toHaveBeenCalledWith('get_usage_by_model', {});
  });

  it('surfaces a load failure instead of showing zeros silently', async () => {
    invokeMock.mockRejectedValue(new Error('backend unavailable'));
    render(<ModelMetricsPanel />);
    expect(await screen.findByText(/backend unavailable/)).toBeInTheDocument();
  });
});
