import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Counter from '../src/Counter.jsx';

describe('Counter', () => {
  it('renders starting count of 0', () => {
    render(<Counter start={0} />);
    expect(screen.getByTestId('count')).toHaveTextContent('0');
  });
  it('increments on button click', () => {
    render(<Counter start={5} />);
    fireEvent.click(screen.getByRole('button', { name: /increment/i }));
    expect(screen.getByTestId('count')).toHaveTextContent('6');
  });
  it('respects the start prop', () => {
    render(<Counter start={42} />);
    expect(screen.getByTestId('count')).toHaveTextContent('42');
  });
});
