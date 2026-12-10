import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, AppState, Easing, Platform, type AppStateStatus } from 'react-native';
import { sharedTicker, type Ticker } from './ticker';

/**
 * Shared progress for the countdown rings (A5 + Stitch hero).
 *
 * One `Animated.Value` per TOTP period (normally just 30 s), so 100 cards
 * share one animation. Its value is the elapsed fraction of the current
 * period (0 → 1). Battery friendly:
 *  - it is driven by the ONE shared second ticker (no extra timers); on each
 *    period roll (or first subscribe / return to foreground) it starts a
 *    single linear `Animated.timing` to 1 on the native driver, so the ring
 *    moves smoothly without JS work per frame;
 *  - the ticker already stops while the app is in the background, so the
 *    ring re-syncs to the wall clock when the app comes back;
 *  - with "reduce motion" on it does not animate: the value jumps once per
 *    second instead.
 */
export class RingClock {
  private readonly entries = new Map<
    number,
    { value: Animated.Value; refs: number; periodIndex: number; anim: Animated.CompositeAnimation | null }
  >();
  private unsubscribe: (() => void) | null = null;
  private appStateSub: { remove(): void } | null = null;
  private reduceMotion = false;

  constructor(
    private readonly ticker: Ticker,
    private readonly now: () => number = Date.now,
    private readonly nativeDriver: boolean = Platform.OS !== 'web',
  ) {}

  /** Elapsed fraction of the current period, from the wall clock. */
  phase(period: number, nowMs = this.now()): number {
    const periodMs = period * 1000;
    return (((nowMs % periodMs) + periodMs) % periodMs) / periodMs;
  }

  /**
   * The shared value for `period` (created once and kept: there is one per
   * distinct period, so the map stays tiny). Pure: does not start anything.
   */
  valueFor(period: number): Animated.Value {
    let entry = this.entries.get(period);
    if (!entry) {
      entry = { value: new Animated.Value(this.phase(period)), refs: 0, periodIndex: -1, anim: null };
      this.entries.set(period, entry);
    }
    return entry.value;
  }

  /** A ring for `period` is on screen: keep its value moving. */
  acquire(period: number): Animated.Value {
    const value = this.valueFor(period);
    const entry = this.entries.get(period)!;
    entry.refs += 1;
    if (!this.unsubscribe) {
      this.unsubscribe = this.ticker.subscribe(this.onTick);
      this.appStateSub = AppState.addEventListener('change', this.onAppState);
    }
    this.sync(period, true);
    return value;
  }

  release(period: number): void {
    const entry = this.entries.get(period);
    if (!entry || entry.refs === 0) return;
    entry.refs -= 1;
    if (entry.refs === 0) {
      entry.anim?.stop();
      entry.anim = null;
    }
    if (this.activeCount() === 0 && this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
      this.appStateSub?.remove();
      this.appStateSub = null;
    }
  }

  /** Number of periods with a ring on screen. */
  activeCount(): number {
    let n = 0;
    for (const entry of this.entries.values()) if (entry.refs > 0) n += 1;
    return n;
  }

  setReduceMotion(on: boolean): void {
    if (on === this.reduceMotion) return;
    this.reduceMotion = on;
    for (const [period, entry] of this.entries) if (entry.refs > 0) this.sync(period, true);
  }

  isAnimating(period: number): boolean {
    const anim = this.entries.get(period)?.anim;
    return anim !== null && anim !== undefined;
  }

  /** Back in the foreground: always re-align (native animations may have paused). */
  private onAppState = (state: AppStateStatus) => {
    if (state !== 'active') return;
    for (const [period, entry] of this.entries) if (entry.refs > 0) this.sync(period, true);
  };

  private onTick = () => {
    for (const [period, entry] of this.entries) if (entry.refs > 0) this.sync(period, false);
  };

  /** Re-aligns the value with the wall clock; restarts the timing on a period roll. */
  private sync(period: number, force: boolean): void {
    const entry = this.entries.get(period);
    if (!entry) return;
    const nowMs = this.now();
    const periodIndex = Math.floor(nowMs / (period * 1000));
    const phase = this.phase(period, nowMs);
    if (this.reduceMotion) {
      entry.anim?.stop();
      entry.anim = null;
      entry.periodIndex = periodIndex;
      entry.value.setValue(phase);
      return;
    }
    // A tick within the same period: the running animation already tracks
    // the clock, unless the ticker was paused (background) and resumed.
    if (!force && periodIndex === entry.periodIndex && entry.anim) return;
    entry.anim?.stop();
    entry.periodIndex = periodIndex;
    entry.value.setValue(phase);
    const anim = Animated.timing(entry.value, {
      toValue: 1,
      duration: Math.max(0, Math.round((1 - phase) * period * 1000)),
      easing: Easing.linear,
      useNativeDriver: this.nativeDriver,
      isInteraction: false,
    });
    entry.anim = anim;
    anim.start(({ finished }) => {
      if (entry.anim === anim && finished) entry.anim = null;
    });
  }
}

let shared: RingClock | null = null;

export function sharedRingClock(): RingClock {
  shared ??= new RingClock(sharedTicker());
  return shared;
}

/** Tests: start from a fresh ring clock. */
export function resetSharedRingClock(): void {
  shared = null;
}

/** Whether the OS "reduce motion" setting is on (live). */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => {
        if (alive) setReduced(on);
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/** Shared elapsed-fraction value for `period`; follows reduce-motion. */
export function useRingPhase(period: number): Animated.Value {
  const clock = sharedRingClock();
  const reduced = useReducedMotion();
  useEffect(() => {
    clock.acquire(period);
    return () => clock.release(period);
  }, [clock, period]);
  useEffect(() => {
    clock.setReduceMotion(reduced);
  }, [clock, reduced]);
  return clock.valueFor(period);
}
