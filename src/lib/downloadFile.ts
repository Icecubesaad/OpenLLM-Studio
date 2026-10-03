/**
 * Save text or bytes to the user's downloads through the webview. Used by every
 * export button so each one produces a real file instead of a toast.
 */
export function downloadFile(filename: string, content: string | Uint8Array, mime = 'application/octet-stream'): void {
  const part: BlobPart = typeof content === 'string' ? content : (content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) as ArrayBuffer);
  const url = URL.createObjectURL(new Blob([part], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** `2026-10-03` — safe for filenames. */
export function fileDateStamp(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}
