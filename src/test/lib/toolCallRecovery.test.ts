import { describe, it, expect } from 'vitest';
import { parseToolCallsFromResponse } from '../../lib/coding/toolCallParser';

describe('parseToolCallsFromResponse', () => {
  // ─── Normal tool call patterns ───

  it('recovers tool_call XML blocks', () => {
    const content = 'I will read the file.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "src/index.ts"}}\n</tool_call>';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe('read_file');
    expect(calls[0].args.path).toBe('src/index.ts');
  });

  it('recovers ```tool_call blocks', () => {
    const content = '```\n```tool_call\n{"name": "read_file", "arguments": {"path": "app.ts"}}\n```';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe('read_file');
    expect(calls[0].args.path).toBe('app.ts');
  });

  it('recovers ```json blocks with tool call structure', () => {
    const content = '```json\n{"name": "write_file", "arguments": {"path": "hello.ts", "content": "console.log(1)", "description": "test"}}\n```';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe('write_file');
    expect(calls[0].args.path).toBe('hello.ts');
    expect(calls[0].args.content).toBe('console.log(1)');
  });

  // ─── Truncated / incomplete JSON recovery ───

  it('recovers truncated ```json block with incomplete content field', () => {
    // This is the exact pattern from the user's bug: model outputs ```json
    // with a write_file call but gets cut off mid-content string
    const content = '```json\n{\n  "name": "write_file",\n  "arguments": {\n    "path": "index.html",\n    "content": "<!DOCTYPE html>\\n<html>\\n<head>\\n  <title>Bakery</title>\\n</head>\\n<body>\\n  <h1>Welcome';
    const calls = parseToolCallsFromResponse(content);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0].tool).toBe('write_file');
    expect(calls[0].args.path).toBe('index.html');
    // Content should be recovered (even if partial)
    expect(calls[0].args.content).toBeDefined();
    expect(typeof calls[0].args.content).toBe('string');
    expect((calls[0].args.content as string).length).toBeGreaterThan(0);
  });

  it('recovers truncated ```json block where content ends mid-line', () => {
    const content = '```json\n{"name": "write_file", "arguments": {"path": "style.css", "content": "body {\\n  margin: 0;\\n  padding';
    const calls = parseToolCallsFromResponse(content);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0].tool).toBe('write_file');
  });

  it('recovers truncated ```json with edit_file call', () => {
    const content = '```json\n{"name": "edit_file", "arguments": {"path": "app.ts", "search": "const x = 1", "replace": "const x = 2", "description": "fix';
    const calls = parseToolCallsFromResponse(content);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0].tool).toBe('edit_file');
    expect(calls[0].args.path).toBe('app.ts');
  });

  // ─── Code block recovery ───

  it('recovers ```html code blocks as write_file calls', () => {
    const content = '```html\n<html><body>Hello</body></html>\n```';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe('write_file');
    expect(calls[0].args.content).toContain('<html>');
  });

  it('recovers ```css code blocks as write_file calls', () => {
    const content = '```css\nbody { margin: 0; }\n```';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe('write_file');
    expect(calls[0].args.path).toContain('.css');
  });

  it('recovers code blocks with filename in info string', () => {
    const content = '```html index.html\n<!DOCTYPE html>\n<html></html>\n```';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(1);
    expect(calls[0].args.path).toBe('index.html');
  });

  it('skips empty code blocks', () => {
    const content = '```html\n\n```';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(0);
  });

  // ─── No tool calls ───

  it('returns empty array for plain text', () => {
    const content = 'Hello, I am a coding assistant.';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(0);
  });

  it('returns empty array for ```json that is not a tool call', () => {
    const content = '```json\n{"type": "config", "value": 42}\n```';
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(0);
  });

  // ─── Multiple tool calls ───

  it('recovers multiple tool calls from text', () => {
    const content = `<tool_call>
{"name": "read_file", "arguments": {"path": "a.ts"}}
</tool_call>
<tool_call>
{"name": "read_file", "arguments": {"path": "b.ts"}}
</tool_call>`;
    const calls = parseToolCallsFromResponse(content);
    expect(calls).toHaveLength(2);
    expect(calls[0].args.path).toBe('a.ts');
    expect(calls[1].args.path).toBe('b.ts');
  });
});
