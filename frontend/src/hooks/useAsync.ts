import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api-client';
import type { Page } from '../api/types';

function isAbort(error: unknown): boolean {
  return error instanceof ApiError && error.kind === 'aborted';
}

/**
 * Loads data for a screen. `load` must be stable (useCallback) and `key`
 * must change whenever its inputs change. Loading is derived from the key of
 * the last finished request, so no state is set synchronously in an effect;
 * stale and aborted answers are ignored.
 */
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>, key: string) {
  const [version, setVersion] = useState(0);
  const requestKey = `${key}#${version}`;
  const [result, setResult] = useState<{ key: string; data?: T; error?: unknown } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted && !isAbort(error)) setResult({ key: requestKey, error });
      },
    );
    return () => controller.abort();
  }, [load, requestKey]);

  const loading = result?.key !== requestKey;
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return {
    /** Last loaded data (kept while reloading, so lists do not flash). */
    data: result?.data,
    error: loading ? undefined : result?.error,
    loading,
    reload,
  };
}

/** Cursor list with "Load more" (admin lists: newest first). */
export function usePagedList<T>(
  fetchPage: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>,
  key: string,
) {
  const first = useCallback((signal: AbortSignal) => fetchPage(undefined, signal), [fetchPage]);
  const { data, error, loading, reload } = useAsync(first, key);
  const [extra, setExtra] = useState<{ key: string; items: T[]; nextCursor: string | null }>({
    key: '',
    items: [],
    nextCursor: null,
  });
  const [moreError, setMoreError] = useState<unknown>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadedKey = useRef<string>('');

  const current = data && extra.key === key ? extra : null;
  const items = data ? [...data.items, ...(current?.items ?? [])] : [];
  const nextCursor = current ? current.nextCursor : (data?.nextCursor ?? null);

  const loadMore = useCallback(async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreError(undefined);
    loadedKey.current = key;
    try {
      const page = await fetchPage(nextCursor, new AbortController().signal);
      if (loadedKey.current !== key) return;
      setExtra((prev) => ({
        key,
        items: [...(prev.key === key ? prev.items : []), ...page.items],
        nextCursor: page.nextCursor,
      }));
    } catch (e) {
      setMoreError(e);
    } finally {
      setLoadingMore(false);
    }
  }, [fetchPage, key, nextCursor]);

  const reloadAll = useCallback(() => {
    setExtra({ key: '', items: [], nextCursor: null });
    reload();
  }, [reload]);

  return {
    items,
    loading,
    error: error ?? moreError,
    hasMore: !!nextCursor,
    loadMore,
    loadingMore,
    reload: reloadAll,
    loaded: data !== undefined,
  };
}
