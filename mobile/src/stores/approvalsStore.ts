import { create } from 'zustand';
import type { ChallengeView } from '../api/schemas';

/**
 * Sign-in requests waiting on THIS phone (Phase 4). Memory only: the list is
 * fetched from the server and never persisted.
 * `deadline` is a LOCAL ms timestamp from the server's `expiresIn`, so a
 * wrong phone clock does not break the countdown.
 */
export interface PendingRequest extends ChallengeView {
  deadline: number;
  /** Web preview "simulate incoming request" (never sent to the server). */
  simulatedNumber?: string;
}

export type ApprovalsLoad = 'idle' | 'loading' | 'ready' | 'error';

interface ApprovalsState {
  items: PendingRequest[];
  load: ApprovalsLoad;
  error: string | null;
  /** A push arrived while the app was open: the list may be stale. */
  incoming: boolean;
  /** A tapped notification asks to open this request. */
  openRequestId: string | null;

  startLoading(): void;
  setItems(views: ChallengeView[], now: number): void;
  setError(message: string): void;
  remove(id: string): void;
  addSimulated(item: PendingRequest): void;
  markIncoming(): void;
  requestOpen(id: string): void;
  consumeOpen(): string | null;
  reset(): void;
}

const initial = {
  items: [] as PendingRequest[],
  load: 'idle' as ApprovalsLoad,
  error: null,
  incoming: false,
  openRequestId: null,
};

export function toPendingRequest(
  view: ChallengeView,
  now: number,
): PendingRequest {
  return { ...view, deadline: now + view.expiresIn * 1000 };
}

export const useApprovalsStore = create<ApprovalsState>()((set, get) => ({
  ...initial,
  startLoading: () => set({ load: 'loading', error: null }),
  setItems: (views, now) =>
    set((s) => ({
      items: [
        ...views
          .filter((v) => v.status === 'pending')
          .map((v) => toPendingRequest(v, now)),
        // Simulated requests are local; keep them across refreshes.
        ...s.items.filter((i) => i.simulatedNumber !== undefined),
      ],
      load: 'ready',
      error: null,
      incoming: false,
    })),
  setError: (error) => set({ load: 'error', error }),
  remove: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
  addSimulated: (item) =>
    set((s) => ({ items: [item, ...s.items], load: 'ready' })),
  markIncoming: () => set({ incoming: true }),
  requestOpen: (openRequestId) => set({ openRequestId }),
  consumeOpen: () => {
    const id = get().openRequestId;
    if (id !== null) set({ openRequestId: null });
    return id;
  },
  reset: () => set({ ...initial }),
}));
