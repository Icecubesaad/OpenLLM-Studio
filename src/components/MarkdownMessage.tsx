import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useState, type ReactNode } from 'react';
import { setClipboardText } from '../lib/tauri';
import { cn } from '../lib/utils';

interface MarkdownMessageProps {
  content: string;
  streaming?: boolean;
  className?: string;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await setClipboardText(text);
    return true;
  } catch {
    // Fall through to browser clipboard support.
  }

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  }
}

function textFromChildren(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(textFromChildren).join('');
  return '';
}

function CodeBlock({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const language = /language-(\w+)/.exec(className || '')?.[1] || 'text';
  const code = textFromChildren(children).replace(/\n$/, '');

  const handleCopy = async () => {
    if (!code) return;
    const ok = await copyText(code);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div data-testid="code-block" className="group my-3 overflow-hidden rounded-xl border border-[#2B2F36] bg-[#0D1117] shadow-[0_10px_30px_rgba(0,0,0,0.18)]">
      <div className="flex items-center justify-between border-b border-[#222832] bg-[#151A21] px-3 py-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-[#8F98A8]">{language}</span>
        <button
          type="button"
          data-testid="code-copy-button"
          onClick={handleCopy}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#303846] px-2 text-[11px] font-medium text-[#D8DEE9] transition-all hover:border-[#C15F3C] hover:text-white"
          title="Copy code"
        >
          {copied ? (
            <svg className="h-3.5 w-3.5 text-[#7AC090]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7" />
            </svg>
          ) : (
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16h8M8 12h8m-6 8h6a2 2 0 002-2V8l-6-6H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
            </svg>
          )}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed text-[#E6EDF3]">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

export function MarkdownMessage({ content, streaming = false, className }: MarkdownMessageProps) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      className={cn(
        'prose prose-sm prose-invert max-w-none text-[14px] leading-7 text-[#ECEFF4]',
        '[&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_p]:my-3 [&_ul]:my-3 [&_ol]:my-3 [&_li]:my-1',
        '[&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:text-base [&_h3]:font-semibold',
        '[&_a]:text-[#E28B68] [&_a]:no-underline hover:[&_a]:underline',
        '[&_blockquote]:border-l-2 [&_blockquote]:border-[#C15F3C] [&_blockquote]:pl-3 [&_blockquote]:text-[#B8C0CC]',
        '[&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:border [&_:not(pre)>code]:border-[#2A2F38] [&_:not(pre)>code]:bg-[#11161D] [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12px] [&_:not(pre)>code]:text-[#F0B58D] [&_:not(pre)>code]:before:content-[\'\'] [&_:not(pre)>code]:after:content-[\'\']',
        streaming && 'after:ml-1 after:inline-block after:h-4 after:w-1.5 after:animate-pulse after:rounded-sm after:bg-[#C15F3C] after:align-middle',
        className,
      )}
      components={{
        code({ inline, className, children, ...props }: any) {
          if (inline) {
            return <code className={className} {...props}>{children}</code>;
          }
          return <CodeBlock className={className}>{children}</CodeBlock>;
        },
      }}
    >
      {content}
    </ReactMarkdown>
  );
}
