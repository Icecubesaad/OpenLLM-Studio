import { MarkdownContent } from './AgentChatPanel';

export function PlanMarkdownCard({ 
  content, 
  onClick 
}: { 
  content?: string;
  onClick?: () => void;
}) {
  if (!content) return null;
  
  return (
    <div 
      className="rounded-xl border border-[rgba(250,249,245,0.08)] bg-[#1a1a18] overflow-hidden my-1.5 max-w-full cursor-pointer hover:border-[rgba(250,249,245,0.15)] transition-colors relative group"
      onClick={onClick}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.05)] bg-[#1f1e1b]">
        <svg className="w-4 h-4 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
        <span className="text-[12px] font-semibold text-[#a09d96]">
          Plan
        </span>
        <div className="ml-auto flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
          <svg className="w-3.5 h-3.5 text-[#6c6a64]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
          </svg>
        </div>
      </div>
      
      <div className="relative max-h-[160px] overflow-hidden p-4">
        <MarkdownContent content={content} />
        
        {/* Gradient fade out at bottom */}
        <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-[#1a1a18] to-transparent pointer-events-none" />
      </div>
    </div>
  );
}
