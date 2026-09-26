import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { EnvironmentVariablesSection } from '../../components/EnvironmentVariablesSection';

// After the subagents-branch settings redesign, cloud API keys live in
// Settings > Integrations (gated by team enforcement there). This component
// is runtime notes only.
describe('EnvironmentVariablesSection', () => {
  it('renders the runtime notes sections', () => {
    render(<EnvironmentVariablesSection />);
    expect(screen.getByText('Parallel Slots')).toBeInTheDocument();
    expect(screen.getByText('Loaded Models')).toBeInTheDocument();
    expect(screen.getByText('Flash Attention')).toBeInTheDocument();
  });

  it('no longer renders cloud API key inputs here (moved to Settings > Integrations)', () => {
    render(<EnvironmentVariablesSection />);
    expect(screen.queryByLabelText(/OpenRouter API Key/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Claude API Key/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/OpenAI API Key/i)).not.toBeInTheDocument();
  });
});
