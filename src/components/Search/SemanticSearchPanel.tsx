import { useState } from 'react';
import { useLicense } from '../../hooks/useLicense';
import { indexWorkspace, semanticSearch, type SemanticSearchResult } from '../../lib/tauri';

export interface SemanticSearchPanelProps {
  dbPath: string;
  workspacePath: string;
  modelPath?: string;
  /** Inline ruled layout for the chat sidebar; the default keeps the bundled panel chrome. */
  compact?: boolean;
}

export function SemanticSearchPanel({ dbPath, workspacePath: initialWorkspacePath = '', modelPath = '', compact = false }: SemanticSearchPanelProps) {
  const { tier, semanticSearchEnabled, isLoading: isLoadingLicense } = useLicense();
  const [workspacePath, setWorkspacePath] = useState(initialWorkspacePath);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(10);
  const [results, setResults] = useState<SemanticSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isIndexing, setIsIndexing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<{ files: number; chunks: number } | null>(null);

  const canSearch = semanticSearchEnabled && !isLoadingLicense && workspacePath.trim().length > 0;

  const handleSearch = async () => {
    if (!canSearch || query.trim().length === 0) return;
    setIsSearching(true);
    setError(null);
    try {
      const searchResults = await semanticSearch(
        dbPath,
        workspacePath,
        query.trim(),
        Math.max(1, Math.min(limit, 50)),
        modelPath
      );
      setResults(searchResults);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  const handleIndex = async () => {
    if (!canSearch || workspacePath.trim().length === 0) return;
    setIsIndexing(true);
    setError(null);
    try {
      const indexingStats = await indexWorkspace(dbPath, workspacePath, modelPath);
      setStats({ files: indexingStats.files_indexed, chunks: indexingStats.chunks_indexed });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsIndexing(false);
    }
  };

  if (isLoadingLicense) {
    return (
      <div className="p-4 text-sm text-ink-dim" data-testid="semantic-search-loading">
        Loading license...
      </div>
    );
  }

  if (!semanticSearchEnabled) {
    // Quiet factual line, not a promo card. Kept separate from the chat empty
    // state so the composer stays the only focal action on that screen.
    return (
      <div className="px-1 py-2 text-[12px] leading-relaxed text-ink-faint" data-testid="semantic-search-upgrade">
        <span>Semantic search is off on this plan. Current tier: </span>
        <span className="text-ink-muted" data-testid="current-tier">{tier}</span>
        <button
          type="button"
          onClick={() => {
            window.open('https://openllm.studio/pricing', '_blank', 'noopener,noreferrer');
          }}
          className="ml-2 text-ink-muted underline-offset-2 transition-colors hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
          data-testid="upgrade-cta-button"
        >
          Upgrade to Pro
        </button>
      </div>
    );
  }

  return (
    <div
      className={compact ? 'border-t border-canvas-hairline pt-3' : 'p-4 rounded-[10px] border border-canvas-hairline bg-canvas-raised'}
      data-testid="semantic-search-panel"
    >
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-[13px] font-medium text-ink">Semantic search</h3>
        <span className="text-xs text-ink-faint" data-testid="current-tier">{tier}</span>
      </div>

      <div className="space-y-3">
        <div>
          <label htmlFor="semantic-workspace" className="block text-xs text-ink-dim mb-1">
            Workspace path
          </label>
          <input
            id="semantic-workspace"
            type="text"
            value={workspacePath}
            onChange={(e) => setWorkspacePath(e.target.value)}
            placeholder="/path/to/your/workspace"
            className="w-full px-3 py-2 rounded-lg bg-canvas border border-hairline-strong text-ink text-sm placeholder:text-ink-faint focus:outline-none focus:border-coral"
            data-testid="semantic-workspace-input"
          />
        </div>

        <div>
          <label htmlFor="semantic-query" className="block text-xs text-ink-dim mb-1">
            Query
          </label>
          <input
            id="semantic-query"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Describe the code you're looking for..."
            className="w-full px-3 py-2 rounded-lg bg-canvas border border-hairline-strong text-ink text-sm placeholder:text-ink-faint focus:outline-none focus:border-coral"
            data-testid="semantic-query-input"
          />
        </div>

        <div className="flex items-center gap-3">
          <div className="w-24">
            <label htmlFor="semantic-limit" className="block text-xs text-ink-dim mb-1">
              Limit
            </label>
            <input
              id="semantic-limit"
              type="number"
              min={1}
              max={50}
              value={limit}
              onChange={(e) => setLimit(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
              className="w-full px-3 py-2 rounded-lg bg-canvas border border-hairline-strong text-ink text-sm focus:outline-none focus:border-coral"
              data-testid="semantic-limit-input"
            />
          </div>

          <button
            onClick={() => void handleIndex()}
            disabled={isIndexing}
            className="mt-5 px-4 py-2 bg-canvas-raised hover:bg-canvas-elevated text-ink rounded-[8px] text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="semantic-index-button"
          >
            {isIndexing ? 'Indexing...' : 'Index'}
          </button>

          <button
            onClick={() => void handleSearch()}
            disabled={isSearching || query.trim().length === 0}
            className="mt-5 px-4 py-2 bg-coral hover:bg-coral-strong text-canvas rounded-[8px] text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="semantic-search-button"
          >
            {isSearching ? 'Searching...' : 'Search'}
          </button>
        </div>

        {error && (
          <div className="text-sm text-coral bg-[rgba(104, 104, 104,0.08)] px-3 py-2 rounded-lg" data-testid="semantic-search-error">
            {error}
          </div>
        )}

        {stats && (
          <div className="text-xs text-ink-faint" data-testid="semantic-index-stats">
            Indexed {stats.files} files, {stats.chunks} chunks
          </div>
        )}

        {results.length > 0 && (
          <div className="space-y-2 max-h-80 overflow-y-auto" data-testid="semantic-search-results">
            {results.map((result, index) => (
              <div
                key={`${result.file_path}:${result.start_line}:${index}`}
                className="p-3 rounded-lg bg-canvas border border-canvas-hairline"
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-coral truncate" title={result.file_path}>
                    {result.file_path}
                  </span>
                  <span className="text-xs text-ink-faint">score: {result.score.toFixed(3)}</span>
                </div>
                <div className="text-xs text-ink-dim">
                  lines {result.start_line}-{result.end_line}
                </div>
                <pre className="mt-2 text-xs text-ink-muted whitespace-pre-wrap font-mono">
                  {result.content.length > 400 ? `${result.content.slice(0, 400)}...` : result.content}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
