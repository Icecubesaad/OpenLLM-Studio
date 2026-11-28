import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConfirmDialog, Segmented, Toggle, errorMessage } from './SettingsKit';

describe('Segmented', () => {
  function Harness() {
    const [v, setV] = useState('a');
    return (
      <Segmented
        label="Mode"
        value={v}
        onChange={setV}
        options={[
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta', disabled: true },
          { value: 'c', label: 'Gamma' },
        ]}
      />
    );
  }

  it('moves with arrow keys and skips disabled options', () => {
    render(<Harness />);
    const alpha = screen.getByRole('radio', { name: 'Alpha' });
    expect(alpha).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(alpha, { key: 'ArrowRight' });
    expect(screen.getByRole('radio', { name: 'Gamma' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Beta' })).toBeDisabled();
  });
});

describe('Toggle', () => {
  it('is a switch that reports its state and flips on click', () => {
    const onChange = vi.fn();
    render(<Toggle label="Flash attention" checked={false} onChange={onChange} />);
    const sw = screen.getByRole('switch', { name: 'Flash attention' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('ConfirmDialog', () => {
  it('stays closed until opened and cancels on Escape', () => {
    const onCancel = vi.fn();
    const { rerender } = render(<ConfirmDialog open={false} title="Delete?" description="x" confirmLabel="Delete" onConfirm={() => {}} onCancel={onCancel} />);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    rerender(<ConfirmDialog open title="Delete?" description="x" confirmLabel="Delete" onConfirm={() => {}} onCancel={onCancel} />);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalled();
  });

  it('requires typing the confirmation word for irreversible actions', () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open title="Erase?" description="x" confirmLabel="Erase everything" requireText="erase" onConfirm={onConfirm} onCancel={() => {}} />);
    const confirm = screen.getByRole('button', { name: 'Erase everything' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'erase' } });
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalled();
  });
});

describe('errorMessage', () => {
  it('flattens whatever Tauri rejects with', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain string')).toBe('plain string');
    expect(errorMessage({ message: 'from object' })).toBe('from object');
  });
});
