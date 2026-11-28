import { useState, useCallback, useRef } from 'react';
import { searchHfModels } from '../lib/tauri';
import { useAppStore } from '../store/appStore';
import type { HfModel } from '../lib/types';

export function useHfSearch() {
  const { hfToken } = useAppStore();
  const [searchResults, setSearchResults] = useState<HfModel[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeSearchQuery, setActiveSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);

  // Results arrive out of order. Guard by request id so a slow earlier query
  // cannot overwrite a newer one (or its "loading" state).
  const requestIdRef = useRef(0);
  const inFlightRef = useRef(false);
  // Mirrors currentPage so loadMore never reads a stale `currentPage` closure.
  const currentPageRef = useRef(0);

  const performSearch = async (query: string, page: number, append: boolean, requestId: number) => {
    if (!query.trim()) {
      setSearchResults([]);
      setHasMore(true);
      setError(null);
      // A superseded request's finally is ignored, so clear the spinner here.
      if (requestId === requestIdRef.current) {
        inFlightRef.current = false;
        setIsSearching(false);
      }
      return;
    }

    inFlightRef.current = true;
    setIsSearching(true);
    setError(null);

    try {
      const results = await searchHfModels(query, page, hfToken || undefined);

      // A newer search/load superseded this response — discard it entirely.
      if (requestId !== requestIdRef.current) return;

      if (append) {
        setSearchResults(prev => [...prev, ...results]);
      } else {
        setSearchResults(results);
      }

      // If we got fewer than 20 results, there are no more pages
      setHasMore(results.length === 20);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      let errorMessage = 'Search failed';

      if (err instanceof Error) {
        errorMessage = err.message;

        // Check if it's a rate limit error
        if (errorMessage.includes('Rate limit exceeded')) {
          // Extract retry time if available
          const match = errorMessage.match(/retry after (\d+) seconds/);
          if (match) {
            const seconds = parseInt(match[1]);
            errorMessage = `Rate limit exceeded. Please wait ${seconds} seconds before searching again.`;
          }
        }
      }

      setError(errorMessage);
      console.error('Search error:', err);
    } finally {
      if (requestId === requestIdRef.current) {
        inFlightRef.current = false;
        setIsSearching(false);
      }
    }
  };

  const setQuery = useCallback((query: string) => {
    setSearchQuery(query);
  }, []);

  const searchModels = useCallback(async (query?: string) => {
    const nextQuery = (query ?? searchQuery).trim();
    // Invalidate anything already in flight before starting the new query.
    const requestId = ++requestIdRef.current;
    inFlightRef.current = false;
    currentPageRef.current = 0;
    setSearchQuery(query ?? searchQuery);
    setActiveSearchQuery(nextQuery);
    setCurrentPage(0);
    setHasMore(true);
    await performSearch(nextQuery, 0, false, requestId);
  }, [searchQuery, hfToken]);

  const loadMore = useCallback(() => {
    if (inFlightRef.current || !hasMore || !activeSearchQuery.trim()) return;
    const requestId = ++requestIdRef.current;
    // Compute the next page from the previous value, not from the `currentPage`
    // captured when this callback was created (loadMore is often held by an
    // observer/listener created earlier).
    const nextPage = currentPageRef.current + 1;
    currentPageRef.current = nextPage;
    setCurrentPage(nextPage);
    void performSearch(activeSearchQuery, nextPage, true, requestId);
  }, [hasMore, activeSearchQuery, hfToken]);

  return {
    searchResults,
    isSearching,
    error,
    searchQuery,
    activeSearchQuery,
    currentPage,
    hasMore,
    setQuery,
    searchModels,
    loadMore,
  };
}
