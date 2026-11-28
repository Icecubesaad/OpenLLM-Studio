import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { ClusterModePanel } from '../../components/ClusterMode';

describe('ClusterModePanel', () => {
  it('renders the cluster mode header and description', () => {
    render(<ClusterModePanel />);
    expect(screen.getByRole('heading', { name: /^Cluster Mode$/i })).toBeInTheDocument();
    expect(screen.getByText(/Distribute inference across multiple worker nodes/i)).toBeInTheDocument();
  });

  it('renders the enable toggle in the off state by default', () => {
    render(<ClusterModePanel />);
    const toggle = screen.getByRole('button', { name: /Toggle cluster mode/i });
    expect(toggle).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('toggles cluster mode on and off when clicked', () => {
    render(<ClusterModePanel />);
    const toggle = screen.getByRole('button', { name: /Toggle cluster mode/i });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('renders sub-tab buttons for Workers, Metrics, and Security', () => {
    render(<ClusterModePanel />);
    expect(screen.getByRole('button', { name: 'Workers' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Metrics' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Security' })).toBeInTheDocument();
  });

  it('displays the Workers view by default', () => {
    render(<ClusterModePanel />);
    expect(screen.getByText(/Connected Workers/i)).toBeInTheDocument();
  });

  it('switches to the Metrics view when Metrics tab is clicked', () => {
    render(<ClusterModePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Metrics' }));
    expect(screen.getByText(/Cluster Metrics/i)).toBeInTheDocument();
  });

  it('switches to the Security view when Security tab is clicked', () => {
    render(<ClusterModePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Security' }));
    expect(screen.getByText(/Cluster Security/i)).toBeInTheDocument();
  });

  it('returns to the Workers view from another tab', () => {
    render(<ClusterModePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Security' }));
    expect(screen.getByText(/Cluster Security/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Workers' }));
    expect(screen.getByText(/Connected Workers/i)).toBeInTheDocument();
  });
});
