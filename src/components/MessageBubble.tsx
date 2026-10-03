import { useEffect, useRef, useState } from 'react';
import type { Message } from '../lib/types';
import { resolveAttachmentName, stripAttachmentMarker } from '../lib/coding/types';
import { MarkdownMessage, copyText } from './MarkdownMessage';

interface MessageBubbleProps {
  message: Message;
}

function getFilePreview(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const label = (ext === 'pdf' ? 'PDF' : ext.toUpperCase().slice(0, 4) || 'FILE');
  return (
    <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md bg-[#2a3747]">
      <span className="text-[10px] font-semibold leading-none text-[#eef3f8]">{label}</span>
    </div>
  );
}

export function AttachmentCard({ name }: { name: string }) {
  return (
    <div className="mb-2 inline-flex max-w-[240px] items-center gap-3 rounded-lg bg-[#1c2733] p-2 pr-3">
      {getFilePreview(name)}
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-[12.5px] font-medium text-[#d6dfe9]">{name}</span>
        <span className="text-[11px] text-[#627181]">Attached document</span>
      </div>
    </div>
  );
}

function CopyMessageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const handleCopy = async () => {
    if (!(await copyText(text))) return;
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={copied ? 'Message copied' : 'Copy message'}
      className="rounded-md px-2 py-1 text-[12px] text-[#627181] opacity-0 transition-opacity hover:bg-[rgba(214,228,243,0.07)] hover:text-[#d6dfe9] focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] group-hover/msg:opacity-100"
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === 'user';

  if (isUser) {
    // Prefer DB attachmentName; fall back to `[Attached: name]` marker in content
    // so reloads still show which PDF/file went with this message.
    const attachmentName = resolveAttachmentName(message);
    const textContent = stripAttachmentMarker(message.content);

    return (
      <div className="mb-5 flex flex-col items-end">
        {attachmentName && (
          <div className="mb-2">
            <AttachmentCard name={attachmentName} />
          </div>
        )}
        {(textContent || !attachmentName) && (
          <div className="max-w-[82%] rounded-[14px] rounded-br-[4px] border border-[rgba(214,228,243,0.07)] bg-[#18222d] px-4 py-2.5 text-[#eef3f8]">
            {textContent && (
              <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{textContent}</p>
            )}
          </div>
        )}
      </div>
    );
  }

  // Assistant message: flat text on the canvas, no bubble.
  return (
    <div className="group/msg mb-6 flex flex-col items-start">
      <div className="w-full min-w-0 px-1 py-1">
        <MarkdownMessage content={message.content} />
      </div>
      <div className="mt-0.5 px-1">
        <CopyMessageButton text={message.content} />
      </div>
    </div>
  );
}
