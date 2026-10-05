import { useState } from 'react';
import { useLicense } from '../../hooks/useLicense';
import { indexWorkspace, semanticSearch, type SemanticSearchResult } from '../../lib/tauri';

export interface SemanticSearchPanelProps {
  dbPath: string;
  workspacePath: string;
  modelPath?: string;
}

export function SemanticSearchPanel({ dbPath, workspacePath: initialWorkspacePath = '', modelPath = '' }: SemanticSearchPanelProps) {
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
      <div className="p-4 text-sm text-[#b1ada1]" data-testid="semantic-search-loading">
        Loading license...
      </div>
    );
  }

  if (!semanticSearchEnabled) {
    return (
      <div className="rounded-[10px] border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] p-3" data-testid="semantic-search-upgrade">
        <h3 className="text-[13px] font-medium text-[#faf9f5]">Semantic Search (Pro+)</h3>
        <p className="mt-1 text-xs leading-relaxed text-[#a09d96]">
          Unlock vector-based semantic code search across your workspace. Available on Pro, Team, and Enterprise tiers.
        </p>
        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="text-xs text-[#6c6a64]">
            Current tier: <span className="font-medium text-[#e8e4dc]" data-testid="current-tier">{tier}</span>
          </span>
          <button
            onClick={() => {
              window.open('https://openllm.studio/pricing', '_blank', 'noopener,noreferrer');
            }}
            className="rounded-md bg-[#C15F3C] px-3 py-1.5 text-xs font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F]"
            data-testid="upgrade-cta-button"
          >
            Upgrade to Pro
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18]" data-testid="semantic-search-panel">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-semibold text-[#faf9f5]">Semantic Search (Pro+)</h3>
        <span className="text-xs text-[#6c6a64]" data-testid="current-tier">{tier}</span>
      </div>

      <div className="space-y-3">
        <div>
          <label htmlFor="semantic-workspace" className="block text-xs text-[#b1ada1] mb-1">
            Workspace path
          </label>
          <input
            id="semantic-workspace"
            type="text"
            value={workspacePath}
            onChange={(e) => setWorkspacePath(e.target.value)}
            placeholder="/path/to/your/workspace"
            className="w-full px-3 py-2 rounded-lg bg-[#141413] border border-[rgba(250,249,245,0.1)] text-[#faf9f5] text-sm placeholder:text-[#6c6a64] focus:outline-none focus:border-[#C15F3C]"
            data-testid="semantic-workspace-input"
          />
        </div>

        <div>
          <label htmlFor="semantic-query" className="block text-xs text-[#b1ada1] mb-1">
            Query
          </label>
          <input
            id="semantic-query"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Describe the code you're looking for..."
            className="w-full px-3 py-2 rounded-lg bg-[#141413] border border-[rgba(250,249,245,0.1)] text-[#faf9f5] text-sm placeholder:text-[#6c6a64] focus:outline-none focus:border-[#C15F3C]"
            data-testid="semantic-query-input"
          />
        </div>

        <div className="flex items-center gap-3">
          <div className="w-24">
            <label htmlFor="semantic-limit" className="block text-xs text-[#b1ada1] mb-1">
              Limit
            </label>
            <input
              id="semantic-limit"
              type="number"
              min={1}
              max={50}
              value={limit}
              onChange={(e) => setLimit(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
              className="w-full px-3 py-2 rounded-lg bg-[#141413] border border-[rgba(250,249,245,0.1)] text-[#faf9f5] text-sm focus:outline-none focus:border-[#C15F3C]"
              data-testid="semantic-limit-input"
            />
          </div>

          <button
            onClick={() => void handleIndex()}
            disabled={isIndexing}
            className="mt-5 px-4 py-2 bg-[#302d29] hover:bg-[#333330] text-[#faf9f5] rounded-lg text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="semantic-index-button"
          >
            {isIndexing ? 'Indexing...' : 'Index'}
          </button>

          <button
            onClick={() => void handleSearch()}
            disabled={isSearching || query.trim().length === 0}
            className="mt-5 px-4 py-2 bg-[#C15F3C] hover:bg-[#A84E2F] text-[#ffffff] rounded-lg text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="semantic-search-button"
          >
            {isSearching ? 'Searching...' : 'Search'}
          </button>
        </div>

        {error && (
          <div className="text-sm text-[#ef4444] bg-[rgba(239,68,68,0.08)] px-3 py-2 rounded-lg" data-testid="semantic-search-error">
            {error}
          </div>
        )}

        {stats && (
          <div className="text-xs text-[#6c6a64]" data-testid="semantic-index-stats">
            Indexed {stats.files} files, {stats.chunks} chunks
          </div>
        )}

        {results.length > 0 && (
          <div className="space-y-2 max-h-80 overflow-y-auto" data-testid="semantic-search-results">
            {results.map((result, index) => (
              <div
                key={`${result.file_path}:${result.start_line}:${index}`}
                className="p-3 rounded-lg bg-[#141413] border border-[rgba(250,249,245,0.07)]"
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-[#C15F3C] truncate" title={result.file_path}>
                    {result.file_path}
                  </span>
                  <span className="text-xs text-[#6c6a64]">score: {result.score.toFixed(3)}</span>
                </div>
                <div className="text-xs text-[#b1ada1]">
                  lines {result.start_line}-{result.end_line}
                </div>
                <pre className="mt-2 text-xs text-[#a09d96] whitespace-pre-wrap font-mono">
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
