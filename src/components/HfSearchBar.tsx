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
    <div role="search" className="flex gap-2">
      <div className="relative flex-1">
        <svg
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#627181]"
          fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search Hugging Face for GGUF models, such as qwen coder"
          aria-label="Search Hugging Face models"
          className="w-full rounded-[10px] border border-[rgba(214,228,243,0.12)] bg-[#101820] py-2.5 pl-10 pr-10 text-[14px] text-[#eef3f8] placeholder-[#627181] transition-colors focus:border-[#f7a41d]/70 focus:outline-none"
        />
        {isSearching && (
          <div className="absolute right-3.5 top-1/2 -translate-y-1/2" aria-hidden="true">
            <LoadingSpinner size="sm" color="coral" />
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onSearch}
        disabled={isSearching || !searchQuery.trim()}
        className="rounded-[10px] bg-[#f7a41d] px-5 py-2.5 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffc15e]"
      >
        Search
      </button>
    </div>
  );
}
