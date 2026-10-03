import { useRef, useEffect } from 'react';
import { LoadingSpinner } from './LoadingSpinner';

interface HfSearchBarProps {
  searchQuery: string;
  onChange: (query: string) => void;
  onSearch: () => void;
  isSearching: boolean;
  autoFocus?: boolean;
}

export function HfSearchBar({ searchQuery, onChange, onSearch, isSearching, autoFocus = false }: HfSearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
    }
  }, [autoFocus]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      onChange('');
      inputRef.current?.blur();
    } else if (e.key === 'Enter' && !isSearching) {
      onSearch();
    }
  };

  return (
    <div className="flex gap-2">
      <div className="relative flex-1">
        <svg
          className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[#627181] pointer-events-none"
          fill="none" stroke="currentColor" viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search HuggingFace GGUF models..."
          aria-label="Search HuggingFace models"
          className="w-full pl-11 pr-11 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
        />
        {isSearching && (
          <div className="absolute right-4 top-1/2 -translate-y-1/2" aria-hidden="true">
            <LoadingSpinner size="sm" color="coral" />
          </div>
        )}
      </div>
      <button
        onClick={onSearch}
        disabled={isSearching || !searchQuery.trim()}
        className="px-5 py-3 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-xl text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
      >
        Search
      </button>
    </div>
  );
}
