import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, EmptyState, LoadingRows, Notice, errorMessage } from '../settings/SettingsKit';

/** Run an async loader on mount, exposing loading / error / reload so no tab fails silently. */
export function useAdminData<T>(loader: () => Promise<T>, deps: ReadonlyArray<unknown> = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await loaderRef.current();
      if (mounted.current) setData(next);
    } catch (e) {
      if (mounted.current) setError(errorMessage(e));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, setData, loading, error, reload };
}

/** Loading skeleton, error with retry, or an empty state; otherwise the children. */
export function DataState({
  loading,
  error,
  onRetry,
  empty,
  emptyTitle,
  emptyDescription,
  emptyAction,
  hasData = true,
  children,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  empty: boolean;
  emptyTitle: string;
  emptyDescription?: ReactNode;
  emptyAction?: ReactNode;
  /** When false (nothing loaded yet) a failed load shows only the error. */
  hasData?: boolean;
  children: ReactNode;
}) {
  if (error && !hasData) {
    return (
      <Notice
        tone="danger"
        title="Couldn’t load this"
        action={
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        }
      >
        {error}
      </Notice>
    );
  }
  if (loading && !hasData) return <LoadingRows rows={4} />;
  return (
    <>
      {error && (
        <div className="mb-3">
          <Notice
            tone="danger"
            title="Couldn’t refresh"
            action={
              <Button size="sm" onClick={onRetry}>
                Try again
              </Button>
            }
          >
            {error}
          </Notice>
        </div>
      )}
      {empty ? (
        <div className="rounded-[10px] border border-dashed border-[rgba(214,228,243,0.12)]">
          <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />
        </div>
      ) : (
        children
      )}
    </>
  );
}

/** `2026-10-03` from an ISO string or a unix timestamp (seconds or milliseconds). */
export function shortDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const d = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function dateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const d = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString();
}

/** Backend refusals worth explaining in plain words. */
export function explainAdminError(raw: string): string {
  if (/only team admins/i.test(raw)) {
    return `${raw} Your profile email (Settings → General) must match an active admin on this team. If nobody on the team is an admin yet, this needs to be set up in the team database first.`;
  }
  if (/seat limit reached/i.test(raw)) return raw;
  return raw;
}
