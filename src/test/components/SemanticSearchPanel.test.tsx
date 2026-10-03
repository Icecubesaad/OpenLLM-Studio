import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SemanticSearchPanel } from '../../components/Search/SemanticSearchPanel';

const mockUseLicense = vi.fn();

vi.mock('../../hooks/useLicense', () => ({
  useLicense: () => mockUseLicense(),
}));

vi.mock('../../lib/tauri', () => ({
  indexWorkspace: vi.fn(),
  semanticSearch: vi.fn(),
}));

describe('SemanticSearchPanel', () => {
  it('renders an upgrade CTA for Free/Hobby tier', () => {
    mockUseLicense.mockReturnValue({
      tier: 'Hobby',
      semanticSearchEnabled: false,
      isLoading: false,
      error: null,
      license: null,
      featureFlags: {},
      refresh: vi.fn(),
    });

    render(<SemanticSearchPanel dbPath="/tmp/test.db" workspacePath="/tmp/workspace" />);

    expect(screen.getByTestId('semantic-search-upgrade')).toBeInTheDocument();
    expect(screen.getByTestId('current-tier')).toHaveTextContent('Hobby');
    expect(screen.getByTestId('upgrade-cta-button')).toHaveTextContent('Upgrade to Pro');
    expect(screen.queryByTestId('semantic-query-input')).not.toBeInTheDocument();
  });

  it('renders query input and search button for Pro tier with semantic_search enabled', () => {
    mockUseLicense.mockReturnValue({
      tier: 'Pro',
      semanticSearchEnabled: true,
      isLoading: false,
      error: null,
      license: { tier: 'Pro', features: ['semantic_search'] },
      featureFlags: { semantic_search: true },
      refresh: vi.fn(),
    });

    render(<SemanticSearchPanel dbPath="/tmp/test.db" workspacePath="/tmp/workspace" />);

    expect(screen.getByTestId('semantic-search-panel')).toBeInTheDocument();
    expect(screen.getByTestId('current-tier')).toHaveTextContent('Pro');
    expect(screen.getByTestId('semantic-query-input')).toBeInTheDocument();
    expect(screen.getByTestId('semantic-search-button')).toBeInTheDocument();
    expect(screen.queryByTestId('semantic-search-upgrade')).not.toBeInTheDocument();
  });
});
