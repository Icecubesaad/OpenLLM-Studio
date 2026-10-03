import { useEffect, useState } from 'react';
import { listWorkspaceFiles, readWorkspaceFile, writeWorkspaceFile, codingAgentChat } from '../../lib/coding/tauri';
import { useAppStore } from '../../store/appStore';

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
  selectedModel?: string;
}

const PROJECT_RULES_DIR = '.openllm/rules';
const LEGACY_KIMCHI_RULES_DIR = '.kimchi/rules';
const CURSOR_RULES_DIR = '.cursor/rules';

export function RulesPanel({ workspaceRoot, selectedId, onSelectRule, selectedModel: selectedModelProp }: RulesPanelProps) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [newRuleInput, setNewRuleInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);

  // Read the model directly from the global store as a fallback — this is the
  // same model displayed in the main composer dropdown.
  const storeSelectedModel = useAppStore((s) => {
    const provider = s.wizardProvider;
    if (provider === 'openrouter') return s.openRouterModel;
    if (provider === 'claude') return s.claudeModel;
    return s.openAiModel;
  });
  const resolvedModel = selectedModelProp || storeSelectedModel;

  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);

  const activeSelectedId = selectedId ?? internalSelectedId;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRules([]);

    async function load() {
      try {
        const [openllmRules, kimchiRules, cursorRules, cursorRulesFile, claudeRulesFile, agentsMd, claudeMd] = await Promise.all([
          loadDirectoryRules(PROJECT_RULES_DIR, workspaceRoot, '.openllm/rules'),
          loadDirectoryRules(LEGACY_KIMCHI_RULES_DIR, workspaceRoot, 'kimchi (legacy)'),
          loadDirectoryRules(CURSOR_RULES_DIR, workspaceRoot, '.cursor/rules'),
          loadRootRule('.cursorrules', workspaceRoot, '.cursorrules'),
          loadRootRule('.clauderules', workspaceRoot, '.clauderules'),
          loadRootRule('AGENTS.md', workspaceRoot, 'AGENTS.md'),
          loadRootRule('CLAUDE.md', workspaceRoot, 'CLAUDE.md'),
        ]);
        if (cancelled) return;

        const combined = [...openllmRules, ...kimchiRules, ...cursorRules, ...cursorRulesFile, ...claudeRulesFile, ...agentsMd, ...claudeMd];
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
  }, [workspaceRoot, refreshKey]);

  const handleSelect = (id: string) => {
    setInternalSelectedId(id);
    onSelectRule?.(id);
  };

  const handleAddRule = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!newRuleInput.trim() || isGenerating) return;

    setIsGenerating(true);
    setGenerateError(null);
    try {
      // Gather project context so the AI can generate project-specific rules
      // instead of just parroting the user's input back as a single bullet.
      let projectContext = '';
      try {
        const entries = await listWorkspaceFiles('.', workspaceRoot);
        const fileNames = (entries as { name: string; type: string }[])
          .filter((e) => e.type === 'file')
          .map((e) => e.name);
        // Read key manifest files to detect the tech stack
        const manifestFiles = ['package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod', 'tsconfig.json', 'Gemfile', 'pom.xml', 'build.gradle'];
        const manifests: string[] = [];
        for (const mf of manifestFiles) {
          if (fileNames.includes(mf)) {
            try {
              const content = await readWorkspaceFile(mf, workspaceRoot);
              // Truncate large manifests to keep the prompt lean
              manifests.push(`--- ${mf} ---\n${content.slice(0, 800)}`);
            } catch {}
          }
        }
        const topLevelDirs = (entries as { name: string; type: string }[])
          .filter((e) => e.type === 'directory' && !e.name.startsWith('.') && e.name !== 'node_modules')
          .map((e) => e.name);
        projectContext = `Project file listing (top level): ${fileNames.join(', ')}\nTop-level directories: ${topLevelDirs.join(', ')}`;
        if (manifests.length > 0) {
          projectContext += `\n\n${manifests.join('\n\n')}`;
        }
      } catch {
        // If context gathering fails, proceed without it
      }

      // If we have a model, use the AI to generate well-formed rules.
      // Otherwise, just append raw text.
      let generatedRule = '';
      if (resolvedModel) {
        const systemContent = `You are an AI assistant helping a developer write project rules for an AI coding agent (AGENTS.md).

Based on the user's instruction and the project context, generate a set of well-formed Markdown rules. Output ONLY the raw markdown lines, each starting with "- ". Do not wrap in code blocks. Do not add headings or commentary.

Guidelines:
- If the user's request is specific (e.g. "Always use TypeScript interfaces"), generate 1-3 concise rules that capture the intent.
- If the user's request is broad (e.g. "generate rules for this project"), analyze the project context (tech stack, frameworks, file structure) and generate 5-12 rules that are genuinely useful for this specific project. Cover: naming conventions, file organization, testing approach, code style, framework-specific patterns, error handling, and any other conventions visible from the project structure.
- Keep each rule concise and actionable — one sentence max per rule.
- Do not over-generate. Only add rules that are genuinely relevant to THIS project.
- Do not repeat rules that would already be obvious to a competent developer.`;

        const userContent = projectContext
          ? `Project context:\n${projectContext}\n\nUser instruction: ${newRuleInput}`
          : `User instruction: ${newRuleInput}`;

        const messages = [
          { role: 'system', content: systemContent },
          { role: 'user', content: userContent },
        ];

        const apiKey = openRouterApiKey || claudeApiKey || openAiApiKey || undefined;
        const result = await codingAgentChat(resolvedModel, messages, undefined, apiKey, null, false);
        
        generatedRule = (result.content || '').trim();
        if (!generatedRule) {
          throw new Error('Model returned an empty response.');
        }
      } else {
        // Fallback: just format it as a raw bullet point, no AI
        generatedRule = `- ${newRuleInput.trim()}`;
      }

      // Try to read existing AGENTS.md, or default to boilerplate
      let existingContent = '';
      try {
        existingContent = await readWorkspaceFile('AGENTS.md', workspaceRoot);
      } catch {
        existingContent = '# Agent Rules\n\nAdd your custom rules and behavior guidelines here.\n';
      }

      const newContent = existingContent.trimEnd() + '\n' + generatedRule + '\n';
      await writeWorkspaceFile('AGENTS.md', newContent, workspaceRoot);

      setNewRuleInput('');
      setRefreshKey((k) => k + 1);
    } catch (err) {
      console.error('Failed to generate rule:', err);
      setGenerateError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsGenerating(false);
    }
  };

  // ─── Natural Language Input Bar (reused across all panel states) ───
  const inputBar = (
    <div className="flex-shrink-0 px-3 py-2.5 border-t border-[rgba(214,228,243,0.06)] bg-[rgba(214,228,243,0.02)]">
      <form onSubmit={handleAddRule} className="flex items-center gap-2">
        <div className="relative flex-1">
          <input
            type="text"
            value={newRuleInput}
            onChange={(e) => { setNewRuleInput(e.target.value); setGenerateError(null); }}
            disabled={isGenerating}
            placeholder="Add a rule — e.g. &quot;Always use TypeScript interfaces&quot;"
            className="w-full bg-[rgba(214,228,243,0.04)] border border-[rgba(214,228,243,0.08)] rounded-lg pl-3 pr-3 py-2 text-[12px] text-[#d6dfe9] placeholder:text-[#3e4a59] focus:outline-none focus:border-[rgba(214,228,243,0.2)] focus:bg-[rgba(214,228,243,0.06)] disabled:opacity-50 transition-all"
          />
        </div>
        <button
          type="submit"
          disabled={!newRuleInput.trim() || isGenerating}
          className="flex-shrink-0 px-3 py-2 rounded-lg bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:text-[#d6dfe9] hover:bg-[rgba(214,228,243,0.12)] disabled:opacity-30 disabled:cursor-not-allowed transition-all text-[11px] font-medium flex items-center gap-1.5"
          title="Add rule to AGENTS.md"
        >
          {isGenerating ? (
            <>
              <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
              Adding…
            </>
          ) : (
            <>
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
              </svg>
              Add
            </>
          )}
        </button>
      </form>
      {generateError && (
        <p className="text-[10px] text-[#E07070] mt-1.5 px-0.5">{generateError}</p>
      )}
    </div>
  );

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex-1 flex items-center justify-center text-[12px] text-[#3e4a59]">
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
            </svg>
            Loading rules…
          </div>
        </div>
        {inputBar}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
          <div className="w-12 h-12 rounded-xl bg-[rgba(224,112,112,0.06)] flex items-center justify-center mb-3">
            <RulesIcon className="w-5 h-5 text-[#E07070]" />
          </div>
          <p className="text-[13px] text-[#8d9cac] mb-1.5">Failed to load rules</p>
          <p className="text-[11px] text-[#627181] max-w-[220px] break-words">{error}</p>
          <button
            type="button"
            onClick={() => setRefreshKey((key) => key + 1)}
            className="mt-3 px-3 py-1.5 rounded-lg bg-[rgba(214,228,243,0.06)] text-[11px] font-medium text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.1)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
          >
            Retry
          </button>
        </div>
        {inputBar}
      </div>
    );
  }

  if (rules.length === 0) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
          <div className="w-12 h-12 rounded-xl bg-[rgba(214,228,243,0.03)] flex items-center justify-center mb-3">
            <RulesIcon className="w-5 h-5 text-[#3e4a59]" />
          </div>
          <p className="text-[13px] text-[#627181] mb-1.5">No rules found</p>
          <p className="text-[11px] text-[#3e4a59] max-w-[260px] mb-4 leading-relaxed">
            Type a rule below and the AI will create{' '}
            <span className="font-mono text-[#627181]">AGENTS.md</span> for you automatically.
          </p>
          <button
            type="button"
            onClick={async () => {
              try {
                await writeWorkspaceFile('AGENTS.md', '# Agent Rules\n\nAdd your custom rules and behavior guidelines here.\n', workspaceRoot);
                setRefreshKey(k => k + 1);
              } catch (err) {
                console.error('Failed to create AGENTS.md', err);
              }
            }}
            className="px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[rgba(214,228,243,0.05)] text-[#d6dfe9] hover:bg-[rgba(214,228,243,0.1)] transition-colors border border-[rgba(214,228,243,0.08)]"
          >
            Create AGENTS.md
          </button>
        </div>
        {inputBar}
      </div>
    );
  }

  const selectedRule = rules.find((rule) => rule.id === activeSelectedId) ?? rules[0];

  return (
    <div className="w-full h-full flex flex-col bg-[#090e14]">
      {/* Main content area */}
      <div className="flex-1 min-h-0 flex">
        {/* Rule list */}
        <div className="w-1/3 min-w-0 h-full overflow-y-auto border-r border-[rgba(214,228,243,0.05)]">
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
                      ? 'bg-[rgba(214,228,243,0.08)] border-[rgba(214,228,243,0.08)]'
                      : 'hover:bg-[rgba(214,228,243,0.04)] border-transparent'
                  }`}
                  title={rule.path}
                >
                  <div className={`text-[12px] truncate ${isSelected ? 'text-[#d6dfe9]' : 'text-[#8d9cac]'}`}>
                    {rule.name}
                  </div>
                  <div className="text-[9px] text-[#3e4a59] mt-0.5 truncate">{rule.source}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Rule preview */}
        <div className="w-2/3 min-w-0 h-full flex flex-col">
          <div className="flex-shrink-0 px-3 py-2 border-b border-[rgba(214,228,243,0.05)]">
            <div className="flex items-center gap-2 min-w-0">
              <RulesIcon className="w-4 h-4 text-[#627181]" />
              <span className="text-[12px] font-medium text-[#d6dfe9] truncate">{selectedRule.name}</span>
            </div>
            <div className="text-[10px] text-[#3e4a59] truncate mt-0.5">{selectedRule.path}</div>
          </div>
          <div className="flex-1 min-h-0 overflow-auto">
            <pre className="p-3 text-[12px] font-mono whitespace-pre-wrap break-all text-[#8d9cac]">
              <code>{selectedRule.content}</code>
            </pre>
          </div>
        </div>
      </div>

      {/* Input bar — always visible at the bottom, full width */}
      {inputBar}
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
