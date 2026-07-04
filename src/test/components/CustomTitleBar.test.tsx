import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CustomTitleBar } from '../../components/CustomTitleBar';

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(() => ({
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
  })),
}));

describe('CustomTitleBar', () => {
  it('renders the logo, title, and window controls', () => {
    render(<CustomTitleBar />);
    expect(screen.getByAltText('OpenLLM Studio')).toBeInTheDocument();
    expect(screen.getByText('OpenLLM Studio')).toBeInTheDocument();
    expect(screen.getByLabelText('Minimize')).toBeInTheDocument();
    expect(screen.getByLabelText('Maximize')).toBeInTheDocument();
    expect(screen.getByLabelText('Close')).toBeInTheDocument();
  });

  it('keeps the drag region on the outer title bar', () => {
    const { container } = render(<CustomTitleBar />);
    const titleBar = container.querySelector('[data-tauri-drag-region]');
    expect(titleBar).toBeInTheDocument();
  });

  it('renders center content when the center prop is provided', () => {
    render(<CustomTitleBar center={<span data-testid="center-slot">Center Tab</span>} />);
    expect(screen.getByTestId('center-slot')).toBeInTheDocument();
    expect(screen.getByText('Center Tab')).toBeInTheDocument();
  });

  it('does not render center content when the center prop is omitted', () => {
    render(<CustomTitleBar />);
    expect(screen.queryByTestId('center-slot')).not.toBeInTheDocument();
  });

  it('renders window controls on the right when center content is provided', () => {
    render(<CustomTitleBar center={<span>Editor / Agent</span>} />);
    expect(screen.getByLabelText('Minimize')).toBeInTheDocument();
    expect(screen.getByLabelText('Maximize')).toBeInTheDocument();
    expect(screen.getByLabelText('Close')).toBeInTheDocument();
  });
});
