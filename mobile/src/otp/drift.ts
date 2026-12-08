import { create } from 'zustand';

/**
 * Phone clock vs server clock (doc 4.5: warn when they differ by more than
 * ~30 s). Uses the HTTP `Date` header of the cheap `/health/live` probe;
 * offset = serverTime - midpoint(request, response). The header has
 * 1-second resolution, so +500 ms centres it. Offline / no header -> null
 * (never warn without evidence).
 */
export const DRIFT_THRESHOLD_MS = 30_000;
export const DRIFT_RECHECK_MS = 10 * 60_000;

export type FetchLike = (url: string, init?: { method?: string; cache?: 'no-store'; signal?: AbortSignal }) => Promise<{
  headers: { get(name: string): string | null };
}>;

export async function measureClockOffset(options: {
  baseUrl: string;
  fetchFn?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
}): Promise<number | null> {
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as FetchLike);
  const now = options.now ?? Date.now;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5_000);
  try {
    const sent = now();
    const response = await fetchFn(`${options.baseUrl}/health/live`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    const received = now();
    const header = response.headers.get('date');
    if (!header) return null;
    const serverMs = Date.parse(header);
    if (Number.isNaN(serverMs)) return null;
    return serverMs + 500 - (sent + received) / 2;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function isDriftSignificant(offsetMs: number | null): boolean {
  return offsetMs !== null && Math.abs(offsetMs) > DRIFT_THRESHOLD_MS;
}

interface ClockState {
  offsetMs: number | null;
  checkedAt: number | null;
  setOffset(offsetMs: number | null, checkedAt: number): void;
  reset(): void;
}

export const useClockStore = create<ClockState>()((set) => ({
  offsetMs: null,
  checkedAt: null,
  setOffset: (offsetMs, checkedAt) => set({ offsetMs, checkedAt }),
  reset: () => set({ offsetMs: null, checkedAt: null }),
}));

/** Measures unless a recent result exists; offline clears the warning. */
export async function checkClock(options: {
  baseUrl: string;
  online: boolean;
  fetchFn?: FetchLike;
  now?: () => number;
  force?: boolean;
}): Promise<void> {
  const now = options.now ?? Date.now;
  const store = useClockStore.getState();
  if (!options.online) {
    store.setOffset(null, now());
    return;
  }
  if (!options.force && store.checkedAt !== null && store.offsetMs !== null && now() - store.checkedAt < DRIFT_RECHECK_MS) {
    return;
  }
  const offset = await measureClockOffset({ baseUrl: options.baseUrl, fetchFn: options.fetchFn, now });
  useClockStore.getState().setOffset(offset, now());
}
