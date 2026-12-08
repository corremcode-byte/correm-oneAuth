import { create } from 'zustand';
import type { AccountSummary } from '../vault/types';
import type { VaultErrorKind } from '../vault/VaultService';

/**
 * UI view of the vault: account summaries only (NO secrets, NO codes).
 * Codes are computed on demand by VaultService while unlocked.
 */
export type VaultStatus = 'locked' | 'opening' | 'ready' | 'error';

/** A just-deleted account that can still be restored (undo window). */
export interface PendingUndo {
  id: string;
  label: string;
}

interface VaultState {
  status: VaultStatus;
  error: { kind: VaultErrorKind; message: string } | null;
  accounts: AccountSummary[];
  pendingUndo: PendingUndo | null;
  set(patch: Partial<Pick<VaultState, 'status' | 'error' | 'accounts' | 'pendingUndo'>>): void;
  reset(): void;
}

export const UNDO_WINDOW_MS = 5_000;

export const useVaultStore = create<VaultState>()((set) => ({
  status: 'locked',
  error: null,
  accounts: [],
  pendingUndo: null,
  set: (patch) => set(patch),
  reset: () => set({ status: 'locked', error: null, accounts: [], pendingUndo: null }),
}));
