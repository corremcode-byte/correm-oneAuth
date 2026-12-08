import { create } from 'zustand';
import type { ActionLink } from '../features/links/deepLinks';

/** Cross-cutting app status: connectivity, forced update, pending deep link. */
interface AppStatusState {
  online: boolean;
  updateRequired: { message: string } | null;
  /** Token from an invite/reset link, kept in memory (never in route params). */
  pendingLink: ActionLink | null;
  setOnline(online: boolean): void;
  requireUpdate(message: string): void;
  setPendingLink(link: ActionLink | null): void;
  /** Returns the pending link of that kind and forgets it. */
  takePendingLink(kind: ActionLink['kind']): ActionLink | null;
}

export const useAppStatusStore = create<AppStatusState>()((set, get) => ({
  online: true,
  updateRequired: null,
  pendingLink: null,
  setOnline: (online) => set({ online }),
  requireUpdate: (message) => set({ updateRequired: { message } }),
  setPendingLink: (pendingLink) => set({ pendingLink }),
  takePendingLink: (kind) => {
    const link = get().pendingLink;
    if (!link || link.kind !== kind) return null;
    set({ pendingLink: null });
    return link;
  },
}));
