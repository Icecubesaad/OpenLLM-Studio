import { useEffect, useState } from 'react';
import { listWorkspaceFiles, readWorkspaceFile } from '../../lib/coding/tauri';

export interface Rule {
  id: string;
  name: string;
  path: string;
  source: string;
  content: string;
}

interface RulesPanelProps {
  workspaceRoot: string;
  selectedId?: string;
  onSelectRule?: (id: string) => void;
}

const PROJECT_RULES_DIR = '.openllm/rules';
const LEGACY_KIMCHI_RULES_DIR = '.kimchi/rules';
const CURSOR_RULES_DIR = '.cursor/rules';

export function RulesPanel({ workspaceRoot, selectedId, onSelectRule }: RulesPanelProps) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);

  const activeSelectedId = selectedId ?? internalSelectedId;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRules([]);

    async function load() {
      try {
        const [openllmRules, kimchiRules, cursorRules, cursorRulesFile, claudeRulesFile] = await Promise.all([
          loadDirectoryRules(PROJECT_RULES_DIR, workspaceRoot, '.openllm/rules'),
          loadDirectoryRules(LEGACY_KIMCHI_RULES_DIR, workspaceRoot, 'kimchi (legacy)'),
          loadDirectoryRules(CURSOR_RULES_DIR, workspaceRoot, '.cursor/rules'),
          loadRootRule('.cursorrules', workspaceRoot, '.cursorrules'),
          loadRootRule('.clauderules', workspaceRoot, '.clauderules'),
        ]);
        if (cancelled) return;

        const combined = [...openllmRules, ...kimchiRules, ...cursorRules, ...cursorRulesFile, ...claudeRulesFile];
        const sorted = combined.sort((a, b) => a.name.localeCompare(b.name));
        setRules(sorted);
        if (sorted.length > 0 && activeSelectedId === null) {
          setInternalSelectedId(sorted[0].id);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-[12px] text-[#4a4844]">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
          </svg>
          Loading rules…
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(224,112,112,0.06)] flex items-center justify-center mb-3">
          <RulesIcon className="w-5 h-5 text-[#E07070]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">Failed to load rules</p>
        <p className="text-[11px] text-[#4a4844] max-w-[220px]">{error}</p>
      </div>
    );
  }

  if (rules.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <RulesIcon className="w-5 h-5 text-[#4a4844]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No rules found.</p>
        <p className="text-[11px] text-[#4a4844] max-w-[220px]">
          Add rule files under{' '}
          <span className="font-mono text-[#6c6a64]">.openllm/rules</span>, or create{' '}
          <span className="font-mono text-[#6c6a64]">.cursorrules</span> /{' '}
          <span className="font-mono text-[#6c6a64]">.clauderules</span> in your project root.
        </p>
      </div>
    );
  }

  const selectedRule = rules.find((rule) => rule.id === activeSelectedId) ?? rules[0];

  const handleSelect = (id: string) => {
    setInternalSelectedId(id);
    onSelectRule?.(id);
  };

  return (
    <div className="w-full h-full flex bg-[#111110]">
      {/* Rule list */}
      <div className="w-1/3 min-w-0 h-full overflow-y-auto border-r border-[rgba(250,249,245,0.05)]">
        <div className="p-2 space-y-1">
          {rules.map((rule) => {
            const isSelected = rule.id === selectedRule.id;
            return (
              <button
                key={rule.id}
                type="button"
                onClick={() => handleSelect(rule.id)}
                className={`w-full text-left px-2 py-1.5 rounded-lg transition-colors border ${
                  isSelected
                    ? 'bg-[rgba(250,249,245,0.08)] border-[rgba(250,249,245,0.08)]'
                    : 'hover:bg-[rgba(250,249,245,0.04)] border-transparent'
                }`}
                title={rule.path}
              >
                <div className={`text-[12px] truncate ${isSelected ? 'text-[#e8e4dc]' : 'text-[#a09d96]'}`}>
                  {rule.name}
                </div>
                <div className="text-[9px] text-[#4a4844] mt-0.5 truncate">{rule.source}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Rule preview */}
      <div className="w-2/3 min-w-0 h-full flex flex-col">
        <div className="flex-shrink-0 px-3 py-2 border-b border-[rgba(250,249,245,0.05)]">
          <div className="flex items-center gap-2 min-w-0">
            <RulesIcon className="w-4 h-4 text-[#6c6a64]" />
            <span className="text-[12px] font-medium text-[#e8e4dc] truncate">{selectedRule.name}</span>
          </div>
          <div className="text-[10px] text-[#4a4844] truncate mt-0.5">{selectedRule.path}</div>
        </div>
        <div className="flex-1 min-h-0 overflow-auto">
          <pre className="p-3 text-[12px] font-mono whitespace-pre-wrap break-all text-[#B1ADA1]">
            <code>{selectedRule.content}</code>
          </pre>
        </div>
      </div>
    </div>
  );
}

async function loadDirectoryRules(
  dir: string,
  workspaceRoot: string,
  source: string
): Promise<Rule[]> {
  try {
    const entries = await listWorkspaceFiles(dir, workspaceRoot);
    if (!Array.isArray(entries)) return [];

    const rules: (Rule | null)[] = await Promise.all(
      entries
        .filter((entry) => entry.type === 'file' && entry.name.toLowerCase().endsWith('.md'))
        .map(async (entry): Promise<Rule | null> => {
          try {
            const content = await readWorkspaceFile(`${dir}/${entry.name}`, workspaceRoot);
            return {
              id: `${dir}/${entry.name}`,
              name: extractRuleTitle(content, entry.name.replace(/\.md$/i, '')),
              path: `${dir}/${entry.name}`,
              source,
              content,
            };
          } catch {
            return null;
          }
        })
    );
    return rules.filter((r): r is Rule => r !== null);
  } catch {
    return [];
  }
}

async function loadRootRule(
  fileName: string,
  workspaceRoot: string,
  source: string
): Promise<Rule[]> {
  try {
    const content = await readWorkspaceFile(fileName, workspaceRoot);
    return [
      {
        id: fileName,
        name: extractRuleTitle(content, fileName),
        path: fileName,
        source,
        content,
      },
    ];
  } catch {
    return [];
  }
}

function extractRuleTitle(content: string, fallback: string): string {
  const match = content.match(/^#\s+(.+)$/m);
  if (match) return match[1].trim();
  return fallback;
}

export function RulesIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
    </svg>
  );
}
