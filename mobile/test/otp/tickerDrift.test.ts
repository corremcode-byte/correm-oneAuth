import { AppState, type AppStateStatus } from 'react-native';
import {
  checkClock,
  DRIFT_RECHECK_MS,
  isDriftSignificant,
  measureClockOffset,
  useClockStore,
  type FetchLike,
} from '../../src/otp/drift';
import { runGeneratorSelfTest } from '../../src/otp/selfTest';
import { Ticker } from '../../src/otp/ticker';

describe('Ticker (one shared timer)', () => {
  let appStateListener: ((s: AppStateStatus) => void) | null;
  const remove = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    appStateListener = null;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListener = listener as (s: AppStateStatus) => void;
      return { remove } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('ticks once per whole second for all subscribers; stops when nobody listens', () => {
    const ticker = new Ticker(Date.now, 'active');
    const a = jest.fn();
    const b = jest.fn();
    const offA = ticker.subscribe(a);
    const offB = ticker.subscribe(b);
    expect(AppState.addEventListener).toHaveBeenCalledTimes(1);
    expect(ticker.isRunning()).toBe(true);
    jest.advanceTimersByTime(3_010);
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
    expect(ticker.getSecond()).toBe(1_003);
    offA();
    expect(ticker.isRunning()).toBe(true);
    offB();
    expect(ticker.isRunning()).toBe(false);
    expect(remove).toHaveBeenCalled();
    jest.advanceTimersByTime(5_000);
    expect(b).toHaveBeenCalledTimes(3);
  });

  it('stops in the background and catches up immediately on return', () => {
    const ticker = new Ticker(Date.now, 'active');
    const listener = jest.fn();
    ticker.subscribe(listener);
    appStateListener!('background');
    expect(ticker.isRunning()).toBe(false);
    jest.advanceTimersByTime(10_000);
    expect(listener).not.toHaveBeenCalled();
    appStateListener!('active');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(ticker.getSecond()).toBe(1_010);
    expect(ticker.isRunning()).toBe(true);
  });

  it('does not start while created in the background', () => {
    const ticker = new Ticker(Date.now, 'background');
    ticker.subscribe(jest.fn());
    expect(ticker.isRunning()).toBe(false);
  });
});

describe('clock drift (doc 4.5)', () => {
  const header = (date: string | null): FetchLike => async () => ({ headers: { get: () => date } });

  afterEach(() => useClockStore.getState().reset());

  it('offset = server Date header (+0.5 s) - request midpoint', async () => {
    let t = 1_700_000_000_000;
    const now = () => {
      const v = t;
      t += 200; // 200 ms round trip
      return v;
    };
    const server = new Date(1_700_000_000_000 + 120_000).toUTCString();
    const offset = await measureClockOffset({ baseUrl: 'https://x', fetchFn: header(server), now });
    expect(offset).toBe(120_000 + 500 - 100);
    expect(isDriftSignificant(offset)).toBe(true);
  });

  it('no Date header, bad header or network failure -> null (never warn without evidence)', async () => {
    expect(await measureClockOffset({ baseUrl: 'https://x', fetchFn: header(null) })).toBeNull();
    expect(await measureClockOffset({ baseUrl: 'https://x', fetchFn: header('not a date') })).toBeNull();
    const failing: FetchLike = async () => {
      throw new TypeError('Network request failed');
    };
    expect(await measureClockOffset({ baseUrl: 'https://x', fetchFn: failing })).toBeNull();
    expect(isDriftSignificant(null)).toBe(false);
  });

  it('threshold is 30 s either way', () => {
    expect(isDriftSignificant(30_000)).toBe(false);
    expect(isDriftSignificant(30_001)).toBe(true);
    expect(isDriftSignificant(-30_001)).toBe(true);
  });

  it('checkClock: offline clears; recent result is reused; force re-measures', async () => {
    const fetchFn = jest.fn(header(new Date(Date.now() + 60_000).toUTCString()));
    await checkClock({ baseUrl: 'https://x', online: true, fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(isDriftSignificant(useClockStore.getState().offsetMs)).toBe(true);
    await checkClock({ baseUrl: 'https://x', online: true, fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await checkClock({ baseUrl: 'https://x', online: true, fetchFn, now: () => Date.now() + DRIFT_RECHECK_MS + 1 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await checkClock({ baseUrl: 'https://x', online: false, fetchFn });
    expect(useClockStore.getState().offsetMs).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('generator self-test (Settings)', () => {
  it('all RFC vectors pass', () => {
    expect(runGeneratorSelfTest()).toMatchObject({ ok: true, passed: 22, total: 22 });
  });
});
