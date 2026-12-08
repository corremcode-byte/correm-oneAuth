import { create } from 'zustand';

/**
 * App lock (doc 4.10 / 9.6): locked on cold start and after the app spent
 * `timeoutSeconds` or more in the background. A timeout of 0 locks on every
 * return to the foreground.
 */
interface LockState {
  locked: boolean;
  backgroundedAt: number | null;
  lock(): void;
  unlock(): void;
  markBackground(now: number): void;
  /** Returns true if the app became locked. */
  evaluateForeground(now: number, timeoutSeconds: number, enabled: boolean): boolean;
}

export function shouldLock(
  backgroundedAt: number | null,
  now: number,
  timeoutSeconds: number,
): boolean {
  if (backgroundedAt === null) return false;
  // Clock moved backwards (manual change): lock to be safe.
  if (now < backgroundedAt) return true;
  return now - backgroundedAt >= timeoutSeconds * 1000;
}

export const useLockStore = create<LockState>()((set, get) => ({
  locked: true,
  backgroundedAt: null,
  lock: () => set({ locked: true }),
  unlock: () => set({ locked: false, backgroundedAt: null }),
  markBackground: (now) => {
    if (get().backgroundedAt === null) set({ backgroundedAt: now });
  },
  evaluateForeground: (now, timeoutSeconds, enabled) => {
    const { backgroundedAt, locked } = get();
    if (!enabled) {
      set({ backgroundedAt: null });
      return false;
    }
    if (!locked && shouldLock(backgroundedAt, now, timeoutSeconds)) {
      set({ locked: true, backgroundedAt: null });
      return true;
    }
    set({ backgroundedAt: null });
    return false;
  },
}));
