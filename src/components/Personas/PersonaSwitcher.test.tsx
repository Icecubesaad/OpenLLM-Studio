import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '../../lib/tauriInvoke';
import { installPersonaHandlers, PERSONA_HANDLERS } from './personaTestHelpers';
import { PersonaSwitcher } from './PersonaSwitcher';

vi.mock('../../lib/tauriInvoke', () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset();
  installPersonaHandlers(invokeMock);
});

describe('PersonaSwitcher', () => {
  it('shows only permitted personas and keeps one always-mounted tabpanel', async () => {
    render(<PersonaSwitcher />);

    expect(await screen.findByTestId('persona-tab-ciso')).toBeInTheDocument();
    for (const id of ['grc', 'it-admin', 'platform', 'developer', 'business', 'agent']) {
      expect(await screen.findByTestId(`persona-tab-${id}`)).toBeInTheDocument();
    }
    const panel = screen.getByTestId('persona-panel');
    expect(panel).toHaveAttribute('role', 'tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', 'persona-tab-business');
    expect(screen.getAllByRole('tab')).toHaveLength(7);
  });

  it('moves focus with arrow keys, Home and End using roving tabindex', async () => {
    const user = userEvent.setup();
    render(<PersonaSwitcher />);
    const ciso = await screen.findByTestId('persona-tab-ciso');
    ciso.focus();

    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('persona-tab-grc')).toHaveFocus();
    expect(screen.getByTestId('persona-tab-grc')).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{End}');
    expect(screen.getByTestId('persona-tab-agent')).toHaveFocus();

    await user.keyboard('{Home}');
    expect(screen.getByTestId('persona-tab-ciso')).toHaveFocus();

    await user.keyboard('{ArrowLeft}');
    expect(screen.getByTestId('persona-tab-agent')).toHaveFocus();
  });

  it('hides gated personas for a read-only viewer', async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === 'rbac_my_permissions') {
        return Promise.resolve({
          role: 'viewer',
          permissions: ['audit:read', 'fleet:task_read'],
          actor: null,
          enforce_sso: false,
        });
      }
      return Promise.resolve(PERSONA_HANDLERS[command]);
    });

    render(<PersonaSwitcher />);

    expect(await screen.findByTestId('persona-tab-ciso')).toBeInTheDocument();
    expect(screen.getByTestId('persona-tab-business')).toBeInTheDocument();
    expect(screen.getByTestId('persona-tab-platform')).toBeInTheDocument();
    expect(screen.queryByTestId('persona-tab-grc')).not.toBeInTheDocument();
    expect(screen.queryByTestId('persona-tab-it-admin')).not.toBeInTheDocument();
    expect(screen.queryByTestId('persona-tab-developer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('persona-tab-agent')).not.toBeInTheDocument();
  });

  it('shows a real error state and recovers on retry', async () => {
    const user = userEvent.setup();
    let fail = true;
    invokeMock.mockImplementation((command: string) => {
      if (command === 'rbac_my_permissions' && fail) return Promise.reject(new Error('RBAC unavailable'));
      return Promise.resolve(PERSONA_HANDLERS[command]);
    });

    render(<PersonaSwitcher />);

    expect(await screen.findByTestId('persona-error')).toHaveTextContent('RBAC unavailable');
    expect(screen.getByRole('tabpanel')).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('persona-tab-business')).toBeInTheDocument());
    expect(screen.queryByTestId('persona-error')).not.toBeInTheDocument();
  });
});
