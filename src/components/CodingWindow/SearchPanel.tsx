import { useState, useEffect, useRef, useCallback } from 'react';
import { grepSearch, globSearch } from '../../lib/coding/tauri';
import type { GrepMatch, GlobMatch } from '../../lib/coding/tauri';

interface SearchPanelProps {
  workspaceRoot: string;
  onFileSelect: (path: string) => void;
}

type SearchMode = 'content' | 'files';

export function SearchPanel({ workspaceRoot, onFileSelect }: SearchPanelProps) {
  const [mode, setMode] = useState<SearchMode>('content');
  const [query, setQuery] = useState('');
  const [caseInsensitive, setCaseInsensitive] = useState(false);
  const [filePattern, setFilePattern] = useState('');
  const [includePattern, setIncludePattern] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [contentResults, setContentResults] = useState<GrepMatch[]>([]);
  const [fileResults, setFileResults] = useState<GlobMatch[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastQueryRef = useRef<string>('');

  // Auto-focus the input when the panel mounts
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Debounced content search (grep)
  useEffect(() => {
    if (mode !== 'content') return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!query.trim()) {
      setContentResults([]);
      setErrorMsg(null);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      setErrorMsg(null);
      try {
        const results = await grepSearch(
          workspaceRoot,
          query,
          filePattern.trim() || undefined,
          caseInsensitive,
          500
        );
        lastQueryRef.current = query;
        setContentResults(results);
      } catch (err) {
        setErrorMsg(String(err));
        setContentResults([]);
      } finally {
        setIsSearching(false);
      }
    }, 220);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, caseInsensitive, filePattern, mode, workspaceRoot]);

  // Debounced file search (glob)
  useEffect(() => {
    if (mode !== 'files') return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!includePattern.trim()) {
      setFileResults([]);
      setErrorMsg(null);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      setErrorMsg(null);
      try {
        const results = await globSearch(workspaceRoot, includePattern, 200);
        lastQueryRef.current = includePattern;
        setFileResults(results.filter((m) => !m.is_dir));
      } catch (err) {
        setErrorMsg(String(err));
        setFileResults([]);
      } finally {
        setIsSearching(false);
      }
    }, 180);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [includePattern, mode, workspaceRoot]);

  const toggleFileExpanded = useCallback((filePath: string) => {
    setExpandedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  }, []);

  const grouped = contentResults.reduce<Record<string, GrepMatch[]>>((acc, m) => {
    (acc[m.path] ||= []).push(m);
    return acc;
  }, {});

  const totalMatches = contentResults.length;
  const fileCount = Object.keys(grouped).length;

  const handleResultClick = (path: string) => {
    onFileSelect(path);
  };

  return (
    <div className="flex flex-col h-full bg-transparent overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 flex items-center justify-between">
        <h2 className="text-[15px] font-medium text-[#E0E0E0] tracking-wide">Search</h2>
        <div className="flex items-center gap-0.5">
          <button
            onClick={() => setShowReplace((s) => !s)}
            className={`click-scale p-1.5 rounded-lg transition-all ${
              showReplace ? 'text-[#C15F3C] bg-[#1f1e1b]' : 'text-[#a09d96] hover:text-white hover:bg-[#2A2A30]'
            }`}
            title="Toggle Replace"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="17 1 21 5 17 9" />
              <path d="M3 11V9a4 4 0 0 1 4-4h14" />
              <polyline points="7 23 3 19 7 15" />
              <path d="M21 13v2a4 4 0 0 1-4 4H3" />
            </svg>
          </button>
          <button
            onClick={() => {
              setQuery('');
              setIncludePattern('');
              setReplaceTerm('');
              setContentResults([]);
              setFileResults([]);
              setErrorMsg(null);
            }}
            className="click-scale p-1.5 rounded-lg text-[#a09d96] hover:text-white hover:bg-[#2A2A30] transition-all"
            title="Clear"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
          </button>
        </div>
      </div>

      {/* Mode tabs */}
      <div className="px-3 pb-2 flex items-center gap-1 text-[11px]">
        <button
          onClick={() => setMode('content')}
          className={`click-scale px-2.5 py-1 rounded-md transition-all ${
            mode === 'content'
              ? 'bg-[#252320] text-[#faf9f5]'
              : 'text-[#a09d96] hover:text-white hover:bg-[#1f1e1b]'
          }`}
        >
          Text
        </button>
        <button
          onClick={() => setMode('files')}
          className={`click-scale px-2.5 py-1 rounded-md transition-all ${
            mode === 'files'
              ? 'bg-[#252320] text-[#faf9f5]'
              : 'text-[#a09d96] hover:text-white hover:bg-[#1f1e1b]'
          }`}
        >
          Files
        </button>
      </div>

      {/* Input area */}
      <div className="px-3 pb-2 flex flex-col gap-1.5">
        {mode === 'content' ? (
          <>
            <div className="relative">
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search text in files"
                spellCheck={false}
                className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.08)] focus:border-[#C15F3C] text-[12px] text-white rounded px-2.5 py-1.5 focus:outline-none placeholder-[#555] font-mono"
              />
            </div>
            {showReplace && (
              <div className="relative">
                <input
                  type="text"
                  value={replaceTerm}
                  onChange={(e) => setReplaceTerm(e.target.value)}
                  placeholder="Replace (visual only — no auto-apply)"
                  spellCheck={false}
                  className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.08)] focus:border-[#C15F3C] text-[12px] text-white rounded px-2.5 py-1.5 focus:outline-none placeholder-[#555] font-mono"
                />
              </div>
            )}
            <div className="flex items-center gap-2 text-[11px] text-[#a09d96]">
              <input
                type="text"
                value={filePattern}
                onChange={(e) => setFilePattern(e.target.value)}
                placeholder="files: *.ts"
                spellCheck={false}
                className="flex-1 bg-[#1f1e1b] border border-[rgba(250,249,245,0.06)] focus:border-[#C15F3C] text-[11px] text-white rounded px-2 py-1 focus:outline-none placeholder-[#555] font-mono"
              />
              <button
                onClick={() => setCaseInsensitive((c) => !c)}
                className={`click-scale px-1.5 py-0.5 rounded border ${
                  caseInsensitive
                    ? 'border-[#C15F3C] text-[#C15F3C]'
                    : 'border-[rgba(250,249,245,0.08)] text-[#777] hover:text-white'
                }`}
                title="Case sensitive"
              >
                Aa
              </button>
            </div>
          </>
        ) : (
          <input
            ref={inputRef}
            type="text"
            value={includePattern}
            onChange={(e) => setIncludePattern(e.target.value)}
            placeholder="File pattern (e.g. **/*.tsx, src/**)"
            spellCheck={false}
            className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.08)] focus:border-[#C15F3C] text-[12px] text-white rounded px-2.5 py-1.5 focus:outline-none placeholder-[#555] font-mono"
          />
        )}
      </div>

      {/* Results summary */}
      {mode === 'content' && query.trim() && (
        <div className="px-4 py-1.5 text-[10px] uppercase tracking-[0.15em] text-[#777] border-b border-[rgba(250,249,245,0.05)] flex items-center gap-2">
          <span className="w-1 h-1 rounded-full bg-[#C15F3C]" />
          {isSearching ? (
            <span>Searching...</span>
          ) : (
            <span>
              {totalMatches} match{totalMatches === 1 ? '' : 'es'} in {fileCount} file{fileCount === 1 ? '' : 's'}
            </span>
          )}
        </div>
      )}
      {mode === 'files' && includePattern.trim() && (
        <div className="px-4 py-1.5 text-[10px] uppercase tracking-[0.15em] text-[#777] border-b border-[rgba(250,249,245,0.05)] flex items-center gap-2">
          <span className="w-1 h-1 rounded-full bg-[#C15F3C]" />
          {isSearching ? <span>Searching...</span> : <span>{fileResults.length} file{fileResults.length === 1 ? '' : 's'}</span>}
        </div>
      )}

      {/* Results */}
      <div className="flex-1 overflow-y-auto py-1">
        {errorMsg && (
          <div className="px-4 py-3 text-[12px] text-[#e57373] font-mono break-all">
            {errorMsg}
          </div>
        )}

        {mode === 'content' && query.trim() && !isSearching && contentResults.length === 0 && !errorMsg && (
          <div className="px-4 py-8 text-center text-[#777] text-xs">No results</div>
        )}

        {mode === 'content' && Object.entries(grouped).map(([filePath, matches]) => {
          const expanded = expandedFiles.has(filePath);
          const fileName = filePath.split(/[\\/]/).pop() || filePath;
          return (
            <div key={filePath} className="mb-0.5">
              <button
                onClick={() => toggleFileExpanded(filePath)}
                className="click-scale w-full flex items-center gap-1.5 px-3 py-1 hover:bg-[#1f1e1b] transition-colors text-left"
              >
                <svg
                  className={`w-3 h-3 text-[#777] transition-transform ${expanded ? 'rotate-90' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
                <span className="text-[12px] text-[#D4D4D4] truncate flex-1" title={filePath}>{fileName}</span>
                <span className="text-[10px] text-[#777] font-mono">{matches.length}</span>
              </button>
              {expanded && (
                <div className="pb-1">
                  {matches.map((m, i) => (
                    <button
                      key={i}
                      onClick={() => handleResultClick(m.path)}
                      className="click-scale w-full flex items-start gap-2 pl-7 pr-3 py-1 hover:bg-[#1f1e1b] transition-colors text-left"
                      title={m.path}
                    >
                      <span className="text-[10px] text-[#C15F3C] font-mono flex-shrink-0 w-8 text-right">
                        {m.line_number}
                      </span>
                      <span className="text-[11px] text-[#a09d96] font-mono truncate flex-1 whitespace-pre-wrap break-all">
                        {m.line_content.trim()}
                      </span>
                    </button>
                  ))}
                  <button
                    onClick={() => handleResultClick(filePath)}
                    className="click-scale w-full pl-7 pr-3 py-1 text-[10px] text-[#777] hover:text-[#C15F3C] transition-colors text-left"
                  >
                    Open file
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {mode === 'files' && includePattern.trim() && !isSearching && fileResults.length === 0 && !errorMsg && (
          <div className="px-4 py-8 text-center text-[#777] text-xs">No files found</div>
        )}

        {mode === 'files' && fileResults.map((m) => {
          const fileName = m.path.split(/[\\/]/).pop() || m.path;
          return (
            <button
              key={m.path}
              onClick={() => handleResultClick(m.path)}
              className="click-scale w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#1f1e1b] transition-colors text-left"
              title={m.path}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-[#777] flex-shrink-0">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              <span className="text-[12px] text-[#D4D4D4] truncate flex-1">{fileName}</span>
              <span className="text-[10px] text-[#555] font-mono flex-shrink-0">{m.size}B</span>
            </button>
          );
        })}

        {mode === 'content' && !query.trim() && (
          <div className="px-4 py-6 text-center text-[#777] text-xs leading-relaxed">
            Search code across the workspace.<br />
            <span className="text-[#555]">Use file patterns to narrow scope.</span>
          </div>
        )}
        {mode === 'files' && !includePattern.trim() && (
          <div className="px-4 py-6 text-center text-[#777] text-xs leading-relaxed">
            Find files by glob pattern.<br />
            <span className="text-[#555]">Try <code className="text-[#C15F3C]">**/*.ts</code> or <code className="text-[#C15F3C]">src/**</code></span>
          </div>
        )}
      </div>
    </div>
  );
}
