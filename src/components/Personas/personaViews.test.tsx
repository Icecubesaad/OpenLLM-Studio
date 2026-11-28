import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '../../lib/tauriInvoke';
import { MetricsDashboard } from '../Enterprise/MetricsDashboard';
import { installPersonaHandlers, PERSONA_HANDLERS } from './personaTestHelpers';
import { AgentView } from './AgentView';
import { BusinessView } from './BusinessView';
import { CisoView } from './CisoView';
import { DeveloperView } from './DeveloperView';
import { GrcView } from './GrcView';
import { ItAdminView } from './ItAdminView';
import { PlatformView } from './PlatformView';

vi.mock('../../lib/tauriInvoke', () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset();
  installPersonaHandlers(invokeMock);
});

describe('persona views show only their own job', () => {
  it('CISO shows posture, audit chain and an explicit ungated-command gap', async () => {
    render(<CisoView />);
    expect(await screen.findByText('Security posture')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText(/12 receipts checked/)).toBeInTheDocument();
    expect(screen.getByText('Local-only enforcement')).toBeInTheDocument();
    expect(screen.getByText(/Ungated command count not measured yet/)).toBeInTheDocument();
  });

  it('GRC shows evidence coverage gap, templates and scheduled exports', async () => {
    render(<GrcView />);
    expect(await screen.findByText('Evidence & compliance')).toBeInTheDocument();
    expect(screen.getByText(/Evidence coverage not measured yet/)).toBeInTheDocument();
    expect(screen.getAllByText('SOC 2 baseline').length).toBeGreaterThan(0);
    expect(screen.getByText(/Retention policy is unavailable from this backend/)).toBeInTheDocument();
    expect(screen.getByText('grc@example.com')).toBeInTheDocument();
  });

  it('IT admin shows seats, SSO/SCIM, reviews, JIT queue and NHI inventory', async () => {
    render(<ItAdminView />);
    expect(await screen.findByText('IT administration')).toBeInTheDocument();
    expect(screen.getByText('Provisioned seats')).toBeInTheDocument();
    expect(screen.getByText('Acme IdP')).toBeInTheDocument();
    expect(screen.getByText('Q4 access review')).toBeInTheDocument();
    expect(screen.getByText('prod-db')).toBeInTheDocument();
    expect(screen.getByText('billing-agent')).toBeInTheDocument();
  });

  it('Platform shows providers, discovery, bundles and fleet', async () => {
    render(<PlatformView />);
    expect(await screen.findByText('Platform delivery')).toBeInTheDocument();
    expect(screen.getByText('local-llama')).toBeInTheDocument();
    expect(screen.getByText('Local runtime')).toBeInTheDocument();
    expect(screen.getByText('Generate bundle')).toBeInTheDocument();
    expect(screen.getByText('Nightly eval')).toBeInTheDocument();
  });

  it('Developer shows keys, usage and a test call that reports its result', async () => {
    const user = userEvent.setup();
    render(<DeveloperView />);
    expect(await screen.findByText('Developer workspace')).toBeInTheDocument();
    expect(screen.getByText('sandbox-dev')).toBeInTheDocument();
    expect(screen.getByText('Recorded completions')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Provider'), 'local-llama');
    await user.click(screen.getByRole('button', { name: 'Run test call' }));
    expect(await screen.findByText(/Provider responded to the health check/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith('provider_health', { id: 'local-llama' });
  });

  it('Business submits a snake_case intake and lists starter kits', async () => {
    const user = userEvent.setup();
    render(<BusinessView />);
    expect(await screen.findByText('Business workspace')).toBeInTheDocument();
    expect(screen.getByText('Contract review')).toBeInTheDocument();
    expect(screen.getByText('Clinical docs')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Owner'), 'dev@example.com');
    await user.type(screen.getByLabelText('Use case'), 'Summarise policy');
    await user.click(screen.getByRole('button', { name: 'Submit intake' }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      'intake_create',
      expect.objectContaining({ use_case: 'Summarise policy', data_class: 'internal' }),
    ));
  });

  it('Agent view lists owners and expiry and can register an agent', async () => {
    const user = userEvent.setup();
    render(<AgentView />);
    expect(await screen.findByText('Agent & non-human identities')).toBeInTheDocument();
    expect(screen.getByText('finance@example.com')).toBeInTheDocument();
    expect(screen.getByText(/31 Dec 2026/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Agent name'), 'new-agent');
    await user.type(screen.getByLabelText('Named owner'), 'team@example.com');
    await user.type(screen.getByLabelText('Purpose'), 'Triage');
    await user.type(screen.getByLabelText('Expiry'), '2026-12-31');
    await user.click(screen.getByRole('button', { name: 'Register agent' }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      'nhi_register',
      expect.objectContaining({ name: 'new-agent', owner: 'team@example.com', expires_at: '2026-12-31' }),
    ));
  });
});

describe('MetricsDashboard', () => {
  it('renders four families with honest values and labelled research targets', async () => {
    render(<MetricsDashboard />);
    expect(await screen.findByText('Organisation metrics')).toBeInTheDocument();

    for (const family of ['Adoption', 'Governance', 'Cost / ROI', 'Operations']) {
      expect(screen.getByRole('heading', { name: family })).toBeInTheDocument();
    }
    expect(screen.getAllByText('2026 research target — not your value').length).toBe(4);
    expect(screen.getAllByText('Not measured yet').length).toBeGreaterThan(5);
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('48 GB')).toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText(/no rows/)).toBeInTheDocument();
  });

  it('does not show a WAU number and marks an unavailable source honestly', async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === 'get_usage_stats') return Promise.reject(new Error('usage API gated'));
      return Promise.resolve(PERSONA_HANDLERS[command]);
    });
    render(<MetricsDashboard />);
    expect(await screen.findByText('Organisation metrics')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0));
    expect(screen.queryByText('70%')).not.toBeInTheDocument();
  });
});
