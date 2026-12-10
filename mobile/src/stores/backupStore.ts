import { create } from 'zustand';

/**
 * UI view of the encrypted backup (Phase 5). No key, no passphrase, no
 * ciphertext: only what the Settings / Backup screens show.
 */
export type BackupPhase =
  /** Nothing happening. */
  | 'idle'
  /** Uploading a new version now. */
  | 'uploading'
  /** A change is waiting to be uploaded (debounce, offline, retry later). */
  | 'waiting'
  /** A newer backup from another phone exists (409). */
  | 'conflict'
  /** Last automatic upload failed in a way that needs the user. */
  | 'error';

interface BackupState {
  /** null = not loaded yet. */
  enabled: boolean | null;
  phase: BackupPhase;
  lastBackupAt: string | null;
  version: number | null;
  pending: boolean;
  message: string | null;
  set(patch: Partial<Omit<BackupState, 'set' | 'reset'>>): void;
  reset(): void;
}

const initial = {
  enabled: null,
  phase: 'idle' as BackupPhase,
  lastBackupAt: null,
  version: null,
  pending: false,
  message: null,
};

export const useBackupStore = create<BackupState>()((set) => ({
  ...initial,
  set: (patch) => set(patch),
  reset: () => set(initial),
}));
