import { describe, expect, it } from 'vitest';
import { extractThinkingBlocks, parseToolCallsFromResponse } from '../../lib/coding/toolCallParser';

describe('extractThinkingBlocks', () => {
  it('returns empty result for no-think content', () => {
    const r = extractThinkingBlocks('Just a plain answer.');
    expect(r.thinking).toBe('');
    expect(r.cleaned).toBe('Just a plain answer.');
    expect(r.liveThinking).toBeNull();
  });

  it('extracts a single closed block', () => {
    const r = extractThinkingBlocks('<think>reason here</think>The answer is 4.');
    expect(r.thinking).toBe('reason here');
    expect(r.cleaned).toBe('The answer is 4.');
    expect(r.liveThinking).toBeNull();
  });

  it('extracts multiple closed blocks joined with blank lines', () => {
    const r = extractThinkingBlocks(
      '<think>first</think>middle text<think>second</think>final'
    );
    expect(r.thinking).toBe('first\n\nsecond');
    expect(r.cleaned).toBe('middle textfinal');
    expect(r.liveThinking).toBeNull();
  });

  it('treats an unclosed <think> as live streaming thinking', () => {
    const r = extractThinkingBlocks('Done part<think>still reasoning about the');
    expect(r.cleaned).toBe('Done part');
    expect(r.thinking).toBe('');
    expect(r.liveThinking).toBe('still reasoning about the');
  });

  it('keeps content after a closed block separate from live thinking', () => {
    const r = extractThinkingBlocks('<think>a</think>answer <think>b');
    expect(r.thinking).toBe('a');
    expect(r.cleaned).toBe('answer');
    expect(r.liveThinking).toBe('b');
  });

  it('parses tool calls out of content that contains think blocks', () => {
    const content = '<think>I should read the file first.</think>{"name":"read_file","arguments":{"path":"src/a.ts"}}';
    const calls = parseToolCallsFromResponse(content);
    expect(calls.length).toBe(1);
    expect(calls[0].tool).toBe('read_file');
  });
});
