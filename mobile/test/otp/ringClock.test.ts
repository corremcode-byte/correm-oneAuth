import { Animated, AppState, type AppStateStatus } from 'react-native';
import { RingClock } from '../../src/otp/ringClock';
import { Ticker } from '../../src/otp/ticker';

const T0 = 1_700_000_020_000; // 10 s into a 30 s period (1_700_000_020 % 30 = 10)

function current(value: Animated.Value): number {
  return (value as unknown as { __getValue(): number }).__getValue();
}

describe('RingClock (shared, battery-friendly countdown ring)', () => {
  let appStateListeners: ((s: AppStateStatus) => void)[];
  const emitAppState = (state: AppStateStatus) => {
    for (const l of [...appStateListeners]) l(state);
  };

  beforeEach(() => {
    jest.useFakeTimers({ now: T0 });
    appStateListeners = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      const l = listener as (s: AppStateStatus) => void;
      appStateListeners.push(l);
      return {
        remove: () => {
          appStateListeners = appStateListeners.filter((x) => x !== l);
        },
      } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('phase is the elapsed fraction of the period from the wall clock', () => {
    const clock = new RingClock(new Ticker(Date.now, 'active'), Date.now, false);
    expect(clock.phase(30, T0)).toBeCloseTo(10 / 30, 5);
    expect(clock.phase(30, T0 + 20_000)).toBe(0);
    expect(clock.phase(60, T0)).toBeCloseTo(((1_700_000_020 % 60) * 1000) / 60_000, 5);
  });

  it('one value per period is shared by every ring; one timing per period roll, not per second', () => {
    const timing = jest.spyOn(Animated, 'timing');
    const clock = new RingClock(new Ticker(Date.now, 'active'), Date.now, false);
    const a = clock.acquire(30);
    const b = clock.acquire(30);
    expect(a).toBe(b);
    expect(clock.valueFor(30)).toBe(a);
    // Started from the current phase, linear, to 1 over the remaining 20 s.
    const last = timing.mock.calls.at(-1)!;
    expect(last[1]).toMatchObject({ toValue: 1, duration: 20_000, useNativeDriver: false });
    const callsAfterStart = timing.mock.calls.length;
    // 5 ticks inside the same period: no new animation.
    jest.advanceTimersByTime(5_010);
    expect(timing.mock.calls.length).toBe(callsAfterStart);
    expect(clock.isAnimating(30)).toBe(true);
    // Period rolls at +20 s: a new timing from 0 over the full 30 s.
    jest.advanceTimersByTime(15_000);
    const roll = timing.mock.calls.at(-1)!;
    expect(timing.mock.calls.length).toBe(callsAfterStart + 1);
    expect(roll[1]).toMatchObject({ toValue: 1 });
    // The ticker fires ~5 ms after the whole second: the rest of the period.
    expect((roll[1] as { duration: number }).duration).toBeGreaterThan(29_900);
    expect((roll[1] as { duration: number }).duration).toBeLessThanOrEqual(30_000);
    clock.release(30);
    clock.release(30);
  });

  it('different periods get separate values', () => {
    const clock = new RingClock(new Ticker(Date.now, 'active'), Date.now, false);
    expect(clock.acquire(30)).not.toBe(clock.acquire(60));
    expect(clock.activeCount()).toBe(2);
    clock.release(30);
    clock.release(60);
    expect(clock.activeCount()).toBe(0);
  });

  it('reduce motion: no animation, the value jumps once per second', () => {
    const timing = jest.spyOn(Animated, 'timing');
    const clock = new RingClock(new Ticker(Date.now, 'active'), Date.now, false);
    clock.setReduceMotion(true);
    const value = clock.acquire(30);
    expect(timing).not.toHaveBeenCalled();
    expect(clock.isAnimating(30)).toBe(false);
    expect(current(value)).toBeCloseTo(10 / 30, 5);
    jest.advanceTimersByTime(3_010);
    expect(current(value)).toBeCloseTo(13 / 30, 2);
    expect(timing).not.toHaveBeenCalled();
    // Turning reduce motion off resumes the smooth animation.
    clock.setReduceMotion(false);
    expect(timing).toHaveBeenCalledTimes(1);
    clock.release(30);
  });

  it('stops the animation and unsubscribes from the ticker when the last ring goes away', () => {
    const ticker = new Ticker(Date.now, 'active');
    const clock = new RingClock(ticker, Date.now, false);
    clock.acquire(30);
    expect(ticker.isRunning()).toBe(true);
    clock.release(30);
    expect(clock.isAnimating(30)).toBe(false);
    expect(ticker.isRunning()).toBe(false);
    // Extra release is harmless.
    clock.release(30);
    expect(clock.activeCount()).toBe(0);
  });

  it('re-syncs to the wall clock when the app returns from the background', () => {
    const timing = jest.spyOn(Animated, 'timing');
    const clock = new RingClock(new Ticker(Date.now, 'active'), Date.now, false);
    const value = clock.acquire(30);
    emitAppState('background');
    // 47 s later (timers are paused in the background, the clock is not).
    jest.setSystemTime(T0 + 47_000);
    const before = timing.mock.calls.length;
    emitAppState('active');
    expect(timing.mock.calls.length).toBeGreaterThan(before);
    expect(current(value)).toBeCloseTo(((10 + 47) % 30) / 30, 5);
    expect(timing.mock.calls.at(-1)![1]).toMatchObject({ duration: 30_000 - 27_000 });
    clock.release(30);
    expect(appStateListeners).toHaveLength(0);
  });

  it('back in the foreground within the same period it still re-aligns', () => {
    const timing = jest.spyOn(Animated, 'timing');
    const clock = new RingClock(new Ticker(Date.now, 'active'), Date.now, false);
    clock.acquire(30);
    const before = timing.mock.calls.length;
    emitAppState('background');
    jest.setSystemTime(T0 + 4_000);
    emitAppState('active');
    expect(timing.mock.calls.length).toBeGreaterThan(before);
    expect(timing.mock.calls.at(-1)![1]).toMatchObject({ duration: 16_000 });
    clock.release(30);
  });
});
