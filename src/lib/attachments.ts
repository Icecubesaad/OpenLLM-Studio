import { parseDocument } from './tauri';

export type ChatAttachment = {
  name: string;
  text: string;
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

/** File input accept list for document attachments. */
export const ATTACHMENT_ACCEPT =
  '.pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.xml,.yaml,.yml,.toml,.ini,.log,.env,' +
  '.ts,.tsx,.js,.jsx,.py,.rs,.go,.java,.rb,.c,.cpp,.h,.hpp,.cs,.css,.scss,.html,.htm,.sql,' +
  '.sh,.bat,.ps1,.vue,.svelte,.svg,.rtf';
