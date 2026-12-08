import { useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

/**
 * ONE shared clock for every code row (A5): a self-aligning timer that
 * fires on each whole second while something is subscribed AND the app is
 * in the foreground. Rows read the current second via `useNowSecond()`, so
 * 100 accounts cost one timer, not 100.
 */
export class Ticker {
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private second: number;
  private active: boolean;
  private appStateSub: { remove(): void } | null = null;

  constructor(
    private readonly now: () => number = Date.now,
    initialAppState: string | null | undefined = AppState.currentState,
  ) {
    this.second = Math.floor(this.now() / 1000);
    this.active = initialAppState !== 'background';
  }

  getSecond = (): number => this.second;

  isRunning(): boolean {
    return this.timer !== null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.appStateSub = AppState.addEventListener('change', this.onAppState);
      this.refresh();
      this.schedule();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stop();
        this.appStateSub?.remove();
        this.appStateSub = null;
      }
    };
  };

  private onAppState = (state: AppStateStatus) => {
    this.active = state !== 'background';
    if (this.active) {
      this.refresh();
      this.schedule();
    } else {
      this.stop();
    }
  };

  private refresh(): void {
    const second = Math.floor(this.now() / 1000);
    if (second !== this.second) {
      this.second = second;
      for (const listener of [...this.listeners]) listener();
    }
  }

  private schedule(): void {
    this.stop();
    if (!this.active || this.listeners.size === 0) return;
    const delay = 1000 - (this.now() % 1000) + 5;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.refresh();
      this.schedule();
    }, delay);
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

let shared: Ticker | null = null;

export function sharedTicker(): Ticker {
  shared ??= new Ticker();
  return shared;
}

/** Tests: start from a fresh ticker (e.g. after installing fake timers). */
export function resetSharedTicker(): void {
  shared = null;
}

/** Current unix time in whole seconds; re-renders once per second. */
export function useNowSecond(): number {
  const ticker = sharedTicker();
  return useSyncExternalStore(ticker.subscribe, ticker.getSecond, ticker.getSecond);
}
