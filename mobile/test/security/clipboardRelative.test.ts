import * as Clipboard from 'expo-clipboard';
import { AppState, type AppStateStatus } from 'react-native';
import { checkClipboardExpiry, copySensitive, setClipboardClock } from '../../src/security/clipboard';
import { relativeTime, requestTimeLabel } from '../../src/ui/relativeTime';

describe('clipboard auto-clear survives app suspension', () => {
  let clock = 1_000_000;
  let listeners: ((s: AppStateStatus) => void)[] = [];

  beforeEach(async () => {
    clock = 1_000_000;
    setClipboardClock(() => clock);
    listeners = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, l) => {
      listeners.push(l as (s: AppStateStatus) => void);
      return { remove: () => (listeners = listeners.filter((x) => x !== l)) } as never;
    });
    jest.useFakeTimers();
    await Clipboard.setStringAsync('');
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    setClipboardClock(Date.now);
  });

  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  it('suspended past the expiry (timer never fired): cleared when the app comes back', async () => {
    await copySensitive('123456', 30);
    clock += 45_000; // JS was frozen: no timer ran
    listeners.forEach((l) => l('active'));
    await flush();
    expect(await Clipboard.getStringAsync()).toBe('');
    expect(listeners).toHaveLength(0); // stopped watching
  });

  it('going to the background after the expiry also clears', async () => {
    await copySensitive('654321', 30);
    clock += 31_000;
    listeners.forEach((l) => l('background'));
    await flush();
    expect(await Clipboard.getStringAsync()).toBe('');
  });

  it('back before the expiry: kept; the timer still clears it later', async () => {
    await copySensitive('111222', 30);
    clock += 10_000;
    listeners.forEach((l) => l('active'));
    await flush();
    expect(await Clipboard.getStringAsync()).toBe('111222');
    clock += 20_000;
    jest.advanceTimersByTime(30_000);
    await flush();
    expect(await Clipboard.getStringAsync()).toBe('');
  });

  it('never wipes something the user copied afterwards', async () => {
    await copySensitive('999000', 30);
    await Clipboard.setStringAsync('my own text');
    clock += 60_000;
    await checkClipboardExpiry();
    expect(await Clipboard.getStringAsync()).toBe('my own text');
  });
});

describe('relative request time', () => {
  const created = Date.UTC(2026, 11, 10, 9, 30, 0);
  it.each([
    [0, 'Just now'],
    [59_000, 'Just now'],
    [60_000, '1 min ago'],
    [59 * 60_000, '59 min ago'],
    [-5_000, 'Just now'], // phone clock behind: never "in the future"
  ])('%i ms later -> %s', (delta, label) => {
    expect(relativeTime(created, created + delta)).toBe(label);
  });

  it('older than an hour / invalid -> clock time only', () => {
    expect(relativeTime(created, created + 61 * 60_000)).toBeNull();
    expect(requestTimeLabel(new Date(created).toISOString(), created + 2 * 3_600_000)).not.toContain('ago');
    expect(requestTimeLabel('not a date', created)).toBe('Unknown');
    expect(requestTimeLabel(new Date(created).toISOString(), created + 1_000)).toMatch(/^Just now · /);
  });
});
