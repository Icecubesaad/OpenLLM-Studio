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
      className="panel overflow-hidden my-3 max-w-full cursor-pointer hover:border-[rgba(193,95,60,0.35)] transition-colors relative group"
      onClick={onClick}
      role={onClick ? 'button' : undefined}
    >
      <div className="flex items-center gap-2.5 px-4 py-3">
        <svg className="w-4 h-4 text-[#D47A5A]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
        <span className="text-[13.5px] font-semibold text-[#faf9f5]">
          Plan
        </span>
        {isCompleted && (
          <span className="text-[11.5px] font-medium px-2 py-0.5 rounded-full bg-[rgba(122,192,144,0.15)] text-[#7ac090]">
            Ready
          </span>
        )}
        <div className="ml-auto flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
          <svg className="w-4 h-4 text-[#a09d96]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
          </svg>
        </div>
      </div>

      <div className="relative max-h-[220px] overflow-hidden px-4 pb-4 pt-1">
        {title && (
          <h3 className="font-display text-[20px] font-semibold text-[#faf9f5] mb-2 leading-snug">{title}</h3>
        )}
        <MarkdownContent content={body || content} />

        {/* Gradient fade out at bottom */}
        <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-[#1f1e1b] to-transparent pointer-events-none" />
      </div>
    </div>
  );
}
