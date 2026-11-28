import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DEFAULT_INTAKE } from '../privateAiHelpers';
import { UseCaseStep } from './UseCaseStep';

describe('UseCaseStep field associations', () => {
  it('links an error alert to the input via a generated id', () => {
    render(
      <UseCaseStep
        value={DEFAULT_INTAKE}
        errors={{ owner: 'Enter a named owner.' }}
        onChange={vi.fn()}
      />,
    );

    const owner = screen.getByTestId('pas-intake-owner');
    const describedBy = owner.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();

    const message = document.getElementById(describedBy as string);
    expect(message).toHaveTextContent('Enter a named owner.');
    expect(message).toHaveAttribute('role', 'alert');
    expect(owner).toHaveAttribute('aria-invalid', 'true');
  });

  it('links the hint to each input when there is no error', () => {
    render(<UseCaseStep value={DEFAULT_INTAKE} errors={{}} onChange={vi.fn()} />);

    for (const [testId, text] of [
      ['pas-intake-owner', 'accountable for the decision'],
      ['pas-intake-workflow', 'actually do day to day'],
      ['pas-intake-model', 'keeps prompts on this machine'],
    ]) {
      const input = screen.getByTestId(testId);
      const describedBy = input.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy as string)).toHaveTextContent(text);
    }

    const hours = screen.getByTestId('pas-baseline-hours');
    expect(hours.getAttribute('aria-describedby')).toBeNull();
  });
});
