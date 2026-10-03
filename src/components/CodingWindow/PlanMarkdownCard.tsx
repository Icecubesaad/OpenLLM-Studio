import { MarkdownContent } from './AgentChatPanel';

export function PlanMarkdownCard({
  content,
  onClick,
  status,
}: {
  content?: string;
  onClick?: () => void;
  status?: 'active' | 'completed';
}) {
  if (!content) return null;

  const titleMatch = content.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : null;
  // Prefer body after the first heading for the preview, fall back to full content.
  const body = titleMatch
    ? content.slice(content.indexOf(titleMatch[0]) + titleMatch[0].length).trim()
    : content;
  const isCompleted = status === 'completed';

  return (
    <div
      className="rounded-xl border border-[rgba(214,228,243,0.08)] bg-[#101820] overflow-hidden my-1.5 max-w-full cursor-pointer hover:border-[rgba(214,228,243,0.15)] transition-colors relative group"
      onClick={onClick}
      role={onClick ? 'button' : undefined}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(214,228,243,0.05)] bg-[#151e27]">
        <svg className="w-4 h-4 text-[#8d9cac]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
        <span className="text-[12px] font-semibold text-[#8d9cac]">
          Plan
        </span>
        {isCompleted && (
          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[rgba(122,192,144,0.15)] text-[#5fd3b3]">
            Ready
          </span>
        )}
        <div className="ml-auto flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
          <svg className="w-3.5 h-3.5 text-[#627181]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
          </svg>
        </div>
      </div>

      <div className="relative max-h-[220px] overflow-hidden p-4">
        {title && (
          <h3 className="text-[15px] font-semibold text-[#d6dfe9] mb-2 leading-snug">{title}</h3>
        )}
        <MarkdownContent content={body || content} />

        {/* Gradient fade out at bottom */}
        <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-[#101820] to-transparent pointer-events-none" />
      </div>
    </div>
  );
}
