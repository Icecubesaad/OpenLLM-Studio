import { describe, it, expect } from 'vitest';
import { expandMentions } from './mentions';

describe('mentions smoke', () => {
  it('imports without crashing', () => {
    expect(typeof expandMentions).toBe('function');
  });
});
