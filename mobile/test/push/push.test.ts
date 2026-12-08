import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  APPROVAL_CHANNEL_ID,
  challengeIdFromData,
  expoPushPlatform,
  unsupportedPushPlatform,
  type DevicePushToken,
  type PushEvent,
  type PushPermission,
  type PushPlatform,
} from '../../src/push/pushPlatform';
import {
  ensurePushPermission,
  pushTokenForRegistration,
  syncPushToken,
  tokenKey,
} from '../../src/push/pushRegistration';
import {
  handlePushTap,
  resetHandledTaps,
} from '../../src/push/usePushNotifications';
import { configureLogger } from '../../src/security/logger';
import { useApprovalsStore } from '../../src/stores/approvalsStore';

const mockPush = (
  Notifications as unknown as { __push: Record<string, unknown> }
).__push as {
  permission: string;
  requestResult: string;
  token: { type: string; data: unknown };
  lastResponse: unknown;
  tokenListeners: Set<(e: unknown) => void>;
  responseListeners: Set<(e: unknown) => void>;
  receivedListeners: Set<(e: unknown) => void>;
  handler: {
    handleNotification: () => Promise<Record<string, boolean>>;
  } | null;
  channels: Map<string, Record<string, unknown>>;
};

const TOKEN: DevicePushToken = {
  provider: 'fcm',
  token: 'fcm-'.padEnd(150, 'a'),
};

function fakePlatform(
  overrides: Partial<PushPlatform> & {
    permission?: PushPermission;
    answer?: PushPermission;
  } = {},
) {
  let permission: PushPermission = overrides.permission ?? 'granted';
  const platform: PushPlatform & { requests: number } = {
    supported: true,
    requests: 0,
    configureForeground: jest.fn(),
    ensureChannel: jest.fn(async () => undefined),
    getPermission: jest.fn(async () => permission),
    requestPermission: jest.fn(async () => {
      platform.requests += 1;
      permission = overrides.answer ?? 'granted';
      return permission;
    }),
    getToken: jest.fn(async () => TOKEN),
    onTokenChange: jest.fn(() => () => undefined),
    onTap: jest.fn(() => () => undefined),
    onForeground: jest.fn(() => () => undefined),
    lastTap: jest.fn(async () => null),
    ...overrides,
  };
  return platform;
}

function memoryStore(initial: string | null = null) {
  let value = initial;
  return {
    getSentPushToken: jest.fn(async () => value),
    setSentPushToken: jest.fn(async (v: string) => {
      value = v;
    }),
    get value() {
      return value;
    },
  };
}

describe('challengeIdFromData', () => {
  it.each([
    [
      { kind: 'approval', challengeId: '0193a1b2-0000-7000-8000-0000000000c1' },
      '0193a1b2-0000-7000-8000-0000000000c1',
    ],
    [{ challengeId: 'abc-123' }, 'abc-123'],
    [{ kind: 'marketing', challengeId: 'abc' }, null],
    [{ kind: 'approval', challengeId: '../../etc' }, null],
    [{ kind: 'approval', challengeId: 42 }, null],
    [null, null],
    ['string', null],
  ])('%j -> %s', (data, expected) => {
    expect(challengeIdFromData(data)).toBe(expected);
  });
});

describe('syncPushToken', () => {
  it('first start: asks permission once, sends the token, remembers it', async () => {
    const platform = fakePlatform({ permission: 'undetermined' });
    const api = { updatePushToken: jest.fn(async () => undefined) };
    const store = memoryStore();
    expect(await syncPushToken({ platform, api, store })).toBe('updated');
    expect(platform.requests).toBe(1);
    expect(api.updatePushToken).toHaveBeenCalledWith('fcm', TOKEN.token);
    expect(store.value).toBe(tokenKey(TOKEN));
  });

  it('same token as last time -> no PATCH (no biometric prompt)', async () => {
    const platform = fakePlatform();
    const api = { updatePushToken: jest.fn() };
    expect(
      await syncPushToken({
        platform,
        api,
        store: memoryStore(tokenKey(TOKEN)),
      }),
    ).toBe('unchanged');
    expect(api.updatePushToken).not.toHaveBeenCalled();
  });

  it('token rotated (listener) -> PATCH with the new token, no permission prompt', async () => {
    const platform = fakePlatform();
    const api = { updatePushToken: jest.fn(async () => undefined) };
    const store = memoryStore(tokenKey(TOKEN));
    const next: DevicePushToken = {
      provider: 'fcm',
      token: 'new-'.padEnd(150, 'b'),
    };
    expect(await syncPushToken({ platform, api, store, token: next })).toBe(
      'updated',
    );
    expect(api.updatePushToken).toHaveBeenCalledWith('fcm', next.token);
    expect(platform.getPermission).not.toHaveBeenCalled();
    expect(store.value).toBe(tokenKey(next));
  });

  it('permission denied -> nothing sent, never asks again when already denied', async () => {
    const platform = fakePlatform({ permission: 'denied' });
    const api = { updatePushToken: jest.fn() };
    expect(await syncPushToken({ platform, api, store: memoryStore() })).toBe(
      'permission_denied',
    );
    expect(platform.requests).toBe(0);
    expect(api.updatePushToken).not.toHaveBeenCalled();
  });

  it('user says no to the prompt -> permission_denied', async () => {
    const platform = fakePlatform({
      permission: 'undetermined',
      answer: 'denied',
    });
    expect(
      await syncPushToken({
        platform,
        api: { updatePushToken: jest.fn() },
        store: memoryStore(),
      }),
    ).toBe('permission_denied');
  });

  it('askPermission false: does not prompt', async () => {
    const platform = fakePlatform({ permission: 'undetermined' });
    expect(
      await syncPushToken({
        platform,
        api: { updatePushToken: jest.fn() },
        store: memoryStore(),
        askPermission: false,
      }),
    ).toBe('permission_denied');
    expect(platform.requests).toBe(0);
  });

  it('server/network/biometric failure -> failed, not remembered, token never logged', async () => {
    const logs: string[] = [];
    configureLogger({ sink: (line) => logs.push(JSON.stringify(line)) });
    try {
      const platform = fakePlatform();
      const store = memoryStore();
      const api = {
        updatePushToken: jest.fn(async () =>
          Promise.reject(new Error('offline')),
        ),
      };
      expect(await syncPushToken({ platform, api, store })).toBe('failed');
      expect(store.value).toBeNull();
      expect(logs.join('\n')).not.toContain(TOKEN.token);
    } finally {
      configureLogger({ sink: () => undefined });
    }
  });

  it('unsupported platform (web) -> unsupported', async () => {
    expect(
      await syncPushToken({
        platform: unsupportedPushPlatform,
        api: { updatePushToken: jest.fn() },
        store: memoryStore(),
      }),
    ).toBe('unsupported');
    expect(await ensurePushPermission(unsupportedPushPlatform)).toBe(false);
  });
});

describe('pushTokenForRegistration', () => {
  it('granted -> token', async () => {
    expect(
      await pushTokenForRegistration(
        fakePlatform({ permission: 'undetermined' }),
      ),
    ).toEqual(TOKEN);
  });
  it('denied -> null (registration continues without push)', async () => {
    expect(
      await pushTokenForRegistration(fakePlatform({ permission: 'denied' })),
    ).toBeNull();
  });
  it('token error -> null', async () => {
    const platform = fakePlatform({
      getToken: jest.fn(async () =>
        Promise.reject(new Error('SERVICE_NOT_AVAILABLE')),
      ),
    });
    expect(await pushTokenForRegistration(platform)).toBeNull();
  });
  it('channel / permission API throws -> null', async () => {
    const platform = fakePlatform({
      ensureChannel: jest.fn(async () => Promise.reject(new Error('x'))),
    });
    expect(await pushTokenForRegistration(platform)).toBeNull();
  });
});

describe('expoPushPlatform (expo-notifications adapter)', () => {
  beforeEach(() => {
    mockPush.permission = 'undetermined';
    mockPush.requestResult = 'granted';
    mockPush.token = { type: 'android', data: TOKEN.token };
    mockPush.channels.clear();
  });

  it('is supported on android / ios only', () => {
    expect(expoPushPlatform.supported).toBe(
      Platform.OS === 'android' || Platform.OS === 'ios',
    );
  });

  it('android channel "approvals": max importance, private on the lock screen', async () => {
    const original = Platform.OS;
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true,
    });
    try {
      await expoPushPlatform.ensureChannel();
      const channel = mockPush.channels.get(APPROVAL_CHANNEL_ID)!;
      expect(channel.importance).toBe(5);
      expect(channel.lockscreenVisibility).toBe(0);
    } finally {
      Object.defineProperty(Platform, 'OS', {
        value: original,
        configurable: true,
      });
    }
  });

  it('permission: get / request map OS statuses', async () => {
    expect(await expoPushPlatform.getPermission()).toBe('undetermined');
    expect(await expoPushPlatform.requestPermission()).toBe('granted');
    mockPush.permission = 'denied';
    expect(await expoPushPlatform.getPermission()).toBe('denied');
  });

  it('native token: android -> fcm, ios -> apns, empty -> error', async () => {
    expect(await expoPushPlatform.getToken()).toEqual({
      provider: 'fcm',
      token: TOKEN.token,
    });
    mockPush.token = { type: 'ios', data: 'a'.repeat(64) };
    expect(await expoPushPlatform.getToken()).toEqual({
      provider: 'apns',
      token: 'a'.repeat(64),
    });
    mockPush.token = { type: 'android', data: '' };
    await expect(expoPushPlatform.getToken()).rejects.toThrow('no token');
  });

  it('foreground handler shows the banner and the list', async () => {
    expoPushPlatform.configureForeground();
    expect(await mockPush.handler!.handleNotification()).toMatchObject({
      shouldShowBanner: true,
      shouldShowList: true,
    });
  });

  it('listeners deliver {id, challengeId}; unsubscribe works', async () => {
    const taps: PushEvent[] = [];
    const tokens: DevicePushToken[] = [];
    const offTap = expoPushPlatform.onTap((e) => taps.push(e));
    const offToken = expoPushPlatform.onTokenChange((t) => tokens.push(t));
    const notification = {
      request: {
        identifier: 'n-1',
        content: { data: { kind: 'approval', challengeId: 'c-1' } },
      },
    };
    mockPush.responseListeners.forEach((l) => l({ notification }));
    mockPush.tokenListeners.forEach((l) =>
      l({ type: 'android', data: 'x'.repeat(100) }),
    );
    mockPush.tokenListeners.forEach((l) => l({ type: 'android', data: '' })); // ignored
    expect(taps).toEqual([{ id: 'n-1', challengeId: 'c-1' }]);
    expect(tokens).toEqual([{ provider: 'fcm', token: 'x'.repeat(100) }]);
    offTap();
    offToken();
    expect(mockPush.responseListeners.size).toBe(0);
    expect(mockPush.tokenListeners.size).toBe(0);

    mockPush.lastResponse = { notification };
    expect(await expoPushPlatform.lastTap()).toEqual({
      id: 'n-1',
      challengeId: 'c-1',
    });
    mockPush.lastResponse = null;
    expect(await expoPushPlatform.lastTap()).toBeNull();
  });
});

describe('handlePushTap', () => {
  beforeEach(() => {
    resetHandledTaps();
    useApprovalsStore.getState().reset();
  });

  it('opens the request once per notification', () => {
    handlePushTap({ id: 'n-1', challengeId: 'c-1' });
    expect(useApprovalsStore.getState().consumeOpen()).toBe('c-1');
    handlePushTap({ id: 'n-1', challengeId: 'c-1' });
    expect(useApprovalsStore.getState().consumeOpen()).toBeNull();
  });

  it('a notification without a challenge id opens nothing', () => {
    handlePushTap({ id: 'n-2', challengeId: null });
    expect(useApprovalsStore.getState().openRequestId).toBeNull();
  });
});
