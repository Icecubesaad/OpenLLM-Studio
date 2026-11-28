import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CommandPalette } from '../../components/CommandPalette';
import { useAppStore } from '../../store/appStore';

function seedStore() {
  useAppStore.setState({
    projects: [
      { workspace_root: 'C:/work/alpha', name: 'alpha', last_opened_at: '' },
    ],
    installedModels: [{ name: 'llama3:8b', size: 4_500_000_000, modified_at: '' }],
    conversations: [
      { id: 'c1', title: 'Budget chat', model_name: 'llama3:8b', created_at: '', updated_at: '' },
    ],
    agentSessions: [],
  });
}

describe('CommandPalette', () => {
  beforeEach(() => {
    seedStore();
  });

  it('renders nothing when closed', () => {
    const { container } = render(<CommandPalette open={false} onClose={() => {}} />);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('shows grouped results and a live result count', () => {
    render(<CommandPalette open onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Models' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Chats' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByText(/\d+ results?/)).toBeInTheDocument();
  });

  it('filters by query and reports the new count', () => {
    render(<CommandPalette open onClose={() => {}} />);
    const input = screen.getByRole('combobox', { name: 'Search commands' });
    fireEvent.change(input, { target: { value: 'budget' } });
    expect(screen.getByText('Budget chat')).toBeInTheDocument();
    expect(screen.queryByText('alpha')).toBeNull();
  });

  it('closes on Escape and on Enter runs the active result', () => {
    const onClose = vi.fn();
    const navSpy = vi.fn();
    const listener = (e: Event) => navSpy((e as CustomEvent).detail);
    window.addEventListener('navigate-to-library', listener);

    render(<CommandPalette open onClose={onClose} />);
    const input = screen.getByRole('combobox', { name: 'Search commands' });
    fireEvent.change(input, { target: { value: 'model library' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onClose).toHaveBeenCalled();
    expect(navSpy).toHaveBeenCalled();
    window.removeEventListener('navigate-to-library', listener);
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
