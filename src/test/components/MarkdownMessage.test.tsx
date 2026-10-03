import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownMessage } from '../../components/MarkdownMessage';

vi.mock('../../lib/tauri', () => ({
  setClipboardText: vi.fn().mockResolvedValue(undefined),
}));

describe('MarkdownMessage', () => {
  it('renders code blocks with a working copy button', async () => {
    const { setClipboardText } = await import('../../lib/tauri');
    render(<MarkdownMessage content={'```js\nconsole.log("hello")\n```'} />);

    await userEvent.click(screen.getByTestId('code-copy-button'));

    expect(setClipboardText).toHaveBeenCalledWith('console.log("hello")');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });
});

describe('MarkdownMessage inline code', () => {
  it('keeps inline code inline instead of rendering a code block', () => {
    render(<MarkdownMessage content={'Run `npm run dev` now.'} />);
    expect(screen.queryByTestId('code-block')).not.toBeInTheDocument();
    expect(screen.getByText('npm run dev').tagName).toBe('CODE');
  });
});
