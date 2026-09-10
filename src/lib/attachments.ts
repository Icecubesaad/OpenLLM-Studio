import { parseDocument } from './tauri';

export type ChatAttachment = {
  name: string;
  text: string;
  /** Base64 data URL — set for image attachments only. */
  dataUrl?: string;
  /** Distinguishes parsed documents from image attachments. */
  kind?: 'text' | 'image';
};

/**
 * Read a user-selected File into an attachment payload for chat/agent.
 * Prefer Rust `parse_document` (PDF / DOCX / text). On unexpected invoke
 * failure, still return a graceful LLM-facing note so the send is never blocked.
 */
export async function readAttachmentFile(file: File): Promise<ChatAttachment> {
  try {
    const buffer = await file.arrayBuffer();
    const text = await parseDocument(file.name, new Uint8Array(buffer));
    return { name: file.name, text };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const ext = file.name.includes('.')
      ? file.name.split('.').pop()!.toLowerCase()
      : '';
    return {
      name: file.name,
      text: `[Attachment "${file.name}": failed to read this file${ext ? ` (.${ext})` : ''}: ${msg}. The agent cannot access this file's contents.]`,
    };
  }
}

/** Supported image extensions for chat/agent attachments. */
export const IMAGE_ATTACHMENT_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif'] as const;

/** Max size (bytes) for an image attachment before it is rejected (~5MB). */
export const MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** True when the File looks like a supported image attachment. */
export function isImageFile(file: File): boolean {
  // Decide by extension only: a recognized extension accepts even when the
  // browser reports an empty MIME type, and a missing extension rejects even
  // with an image/* MIME (prevents mis-typed files sneaking through).
  const ext = file.name.includes('.')
    ? file.name.split('.').pop()!.toLowerCase()
    : '';
  return (IMAGE_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext);
}

/**
 * Read a user-selected image into an attachment carrying a base64 data URL.
 * Throws (caller should surface the message) on unsupported types and when the
 * file exceeds MAX_IMAGE_ATTACHMENT_BYTES.
 */
export async function readImageAttachment(file: File): Promise<ChatAttachment> {
  if (!isImageFile(file)) {
    throw new Error(
      `"${file.name}" is not a supported image (use png, jpg, jpeg, webp or gif).`,
    );
  }
  if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Image is too large (${mb}MB). The limit is 5MB — compress or resize it first.`,
    );
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read the image file.'));
    reader.readAsDataURL(file);
  });
  return {
    name: file.name,
    // LLM-facing note; local GGUF models can't see images, so stay honest.
    text: `[Image attachment "${file.name}". The image itself is shown to the user; this model may not be able to view images.]`,
    dataUrl,
    kind: 'image',
  };
}

/** File input accept list for document + image attachments. */
export const ATTACHMENT_ACCEPT =
  '.pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.xml,.yaml,.yml,.toml,.ini,.log,.env,' +
  '.ts,.tsx,.js,.jsx,.py,.rs,.go,.java,.rb,.c,.cpp,.h,.hpp,.cs,.css,.scss,.html,.htm,.sql,' +
  '.sh,.bat,.ps1,.vue,.svelte,.svg,.rtf,' +
  '.png,.jpg,.jpeg,.webp,.gif';

// ─── Image attachment persistence markers ────────────────────────────────────
// The agent_messages DB table has no attachments column; text attachments
// persist via an `[Attached: NAME]` marker in `content`. Images mirror that:
// a marker line plus an HTML comment carrying the data URL, both stripped
// before display and before building model-facing API history.

export const IMAGE_ATTACHMENT_MARKER = /^\[Attached image:\s*([^\]]+)\]\s*\n*/;

const IMAGE_DATA_COMMENT_RE =
  /<!--img:(data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+)-->/;

/** Build persisted message content for an image attachment send. */
export function buildImageAttachmentContent(
  name: string,
  dataUrl: string,
  body: string,
): string {
  return `[Attached image: ${name}]\n<!--img:${dataUrl}-->\n\n${body}`;
}

/** Extract the attached image's name/dataUrl from message content, if any. */
export function extractImageAttachment(content: string): {
  name?: string;
  dataUrl?: string;
} {
  const name = content.match(IMAGE_ATTACHMENT_MARKER)?.[1]?.trim();
  const dataUrl = content.match(IMAGE_DATA_COMMENT_RE)?.[1];
  if (!name && !dataUrl) return {};
  return { name: name || undefined, dataUrl: dataUrl || undefined };
}

/** Message body with image-attachment markers removed (for display/API). */
export function stripImageAttachment(content: string): string {
  return content.replace(IMAGE_DATA_COMMENT_RE, '').replace(IMAGE_ATTACHMENT_MARKER, '').trim();
}
