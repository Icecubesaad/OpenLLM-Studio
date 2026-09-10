import { describe, it, expect, beforeAll } from 'vitest';
import {
  readImageAttachment,
  isImageFile,
  MAX_IMAGE_ATTACHMENT_BYTES,
  buildImageAttachmentContent,
  extractImageAttachment,
  stripImageAttachment,
} from './attachments';
import { buildApiChatHistory } from './coding/chatHistory';
import type { AgentMessage } from './coding/types';

// Minimal FileReader stub — readImageAttachment only uses readAsDataURL.
class FakeFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(_file: File) {
    this.result = `data:image/png;base64,${btoa('fakepng-' + _file.name)}`;
    this.onload?.();
  }
}

const PNG_FILE = 'data:image/png;base64,aGVsbG8=';

function pngFile(name = 'shot.png', size = 100): File {
  const f = new File(['x'], name, { type: 'image/png' });
  if (f.size !== size) {
    Object.defineProperty(f, 'size', { value: size });
  }
  return f;
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).FileReader = FakeFileReader;
});

describe('isImageFile', () => {
  it('detects images by mime type and extension', () => {
    expect(isImageFile(new File(['x'], 'a.png', { type: 'image/png' }))).toBe(true);
    expect(isImageFile(pngFile('noext-jpg', 10))).toBe(false);
    expect(isImageFile(new File(['x'], 'b.webp', { type: '' }))).toBe(true);
    expect(isImageFile(new File(['x'], 'c.txt'))).toBe(false);
  });
});

describe('readImageAttachment', () => {
  it('rejects files over the ~5MB cap without reading them', async () => {
    await expect(
      readImageAttachment(pngFile('huge.png', MAX_IMAGE_ATTACHMENT_BYTES + 1)),
    ).rejects.toThrow(/too large/i);
  });

  it('rejects unsupported types at the boundary (not just accept list)', async () => {
    await expect(readImageAttachment(new File(['x'], 'evil.exe'))).rejects.toThrow(/not a supported image/i);
  });

  it('returns a kind=image attachment carrying a base64 data URL', async () => {
    const att = await readImageAttachment(pngFile());
    expect(att.kind).toBe('image');
    expect(att.name).toBe('shot.png');
    expect(att.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(att.text).toContain('shot.png');
  });
});

describe('image attachment content serialization', () => {
  const dataUrl = PNG_FILE;

  it('buildImageAttachmentContent embeds marker + comment + body', () => {
    const content = buildImageAttachmentContent('pic.png', dataUrl, 'what is this?');
    expect(content).toContain('[Attached image: pic.png]');
    expect(content).toContain(`<!--img:${dataUrl}-->`);
    expect(content.endsWith('what is this?')).toBe(true);
  });

  it('extractImageAttachment recovers name and dataUrl from persisted content', () => {
    const content = buildImageAttachmentContent('pic.png', dataUrl, 'hello');
    const extracted = extractImageAttachment(content);
    expect(extracted.name).toBe('pic.png');
    expect(extracted.dataUrl).toBe(dataUrl);
    expect(extractImageAttachment('plain text')).toEqual({});
  });

  it('stripImageAttachment removes both markers for display/API use', () => {
    const content = buildImageAttachmentContent('pic.png', dataUrl, 'hello world');
    expect(stripImageAttachment(content)).toBe('hello world');
  });

  it('model-facing API history never contains the base64 blob', () => {
    const msg: AgentMessage = {
      id: 'm1',
      role: 'user',
      content: buildImageAttachmentContent('pic.png', dataUrl, 'describe this'),
      createdAt: 't',
    };
    const api = buildApiChatHistory([msg]);
    expect(api).toHaveLength(1);
    expect(api[0].content).not.toContain('base64');
    expect(api[0].content).toContain('describe this');
  });

  it('text attachments still serialize through unchanged', () => {
    const msg: AgentMessage = {
      id: 'm2',
      role: 'user',
      content: '[Attached: notes.txt]\n\nsummarize',
      createdAt: 't',
    };
    const api = buildApiChatHistory([msg]);
    expect(api[0].content).toBe('[Attached: notes.txt]\n\nsummarize');
  });
});
