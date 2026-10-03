import { Streamdown } from 'streamdown';
import { useState, type ReactNode } from 'react';
import { setClipboardText } from '../lib/tauri';
import { cn } from '../lib/utils';

interface MarkdownMessageProps {
  content: string;
  streaming?: boolean;
  className?: string;
}

export async function copyText(text: string): Promise<boolean> {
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
    <div data-testid="code-block" className="group my-3 overflow-hidden rounded-[10px] border border-[rgba(214,228,243,0.10)] bg-[#070b10] text-left">
      <div className="flex items-center justify-between border-b border-[rgba(214,228,243,0.07)] bg-[#0d141b] py-1.5 pl-3 pr-1.5">
        <span className="font-mono text-[11px] text-[#8d9cac]">{language}</span>
        <button
          type="button"
          data-testid="code-copy-button"
          onClick={handleCopy}
          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-[#8d9cac] transition-colors hover:bg-[rgba(214,228,243,0.07)] hover:text-[#eef3f8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
          title="Copy code"
          aria-label={copied ? 'Code copied' : 'Copy code'}
        >
          {copied ? (
            <svg className="h-3.5 w-3.5 text-[#5fd3b3]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7" />
            </svg>
          ) : (
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="9" width="11" height="11" rx="2" strokeWidth={1.8} />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M5 15V6a2 2 0 0 1 2-2h8" />
            </svg>
          )}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed text-[#d6dfe9]">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

export function MarkdownMessage({ content, streaming = false, className }: MarkdownMessageProps) {
  return (
    <Streamdown
      className={cn(
        'prose prose-sm prose-invert max-w-none text-[15px] leading-[1.7] text-[#d6dfe9]',
        '[&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_p]:my-3 [&_ul]:my-3 [&_ol]:my-3 [&_li]:my-1',
        '[&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:text-base [&_h3]:font-semibold',
        // No typography plugin is installed, and preflight strips list markers.
        '[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:marker:text-[#627181]',
        // Streamdown tables use shadcn tokens this app does not define; map them to the palette.
        '[&_[data-streamdown=table-wrapper]]:border-[rgba(214,228,243,0.10)] [&_[data-streamdown=table-wrapper]]:bg-[#101820] [&_[data-streamdown=table-wrapper]>div:last-child]:border-[rgba(214,228,243,0.10)] [&_[data-streamdown=table-wrapper]>div:last-child]:bg-[#0b1118]',
        '[&_[data-streamdown=table]]:divide-[rgba(214,228,243,0.07)] [&_[data-streamdown=table-body]]:divide-[rgba(214,228,243,0.07)] [&_[data-streamdown=table-row]]:border-[rgba(214,228,243,0.07)] [&_[data-streamdown=table-header]]:bg-[#151e27]',
        '[&_[data-streamdown=table-wrapper]_button]:text-[#8d9cac] hover:[&_[data-streamdown=table-wrapper]_button]:text-[#eef3f8]',
        '[&_a]:text-[#ffc15e] [&_a]:no-underline hover:[&_a]:underline',
        '[&_blockquote]:border-l-2 [&_blockquote]:border-[#f7a41d] [&_blockquote]:pl-3 [&_blockquote]:text-[#8d9cac]',
        '[&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:border [&_:not(pre)>code]:border-[rgba(214,228,243,0.10)] [&_:not(pre)>code]:bg-[#070b10] [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12.5px] [&_:not(pre)>code]:text-[#ffc15e] [&_:not(pre)>code]:before:content-[\'\'] [&_:not(pre)>code]:after:content-[\'\']',
        streaming && 'after:ml-1 after:inline-block after:h-4 after:w-1.5 after:animate-pulse after:rounded-sm after:bg-[#f7a41d] after:align-middle',
        className,
      )}
      components={{
        // react-markdown v9 no longer passes `inline`: a fenced block always has
        // a language class or a trailing newline, an inline span never does.
        code({ className, children, ...props }: any) {
          const isBlock = /language-/.test(className || '') || textFromChildren(children).includes('\n');
          if (!isBlock) {
            return <code className={className} {...props}>{children}</code>;
          }
          return <CodeBlock className={className}>{children}</CodeBlock>;
        },
      }}
    >
      {content}
    </Streamdown>
  );
}
