import { act, renderHook, waitFor } from '@testing-library/react-native';
import type {
  DevicePushToken,
  PushEvent,
  PushPlatform,
} from '../../src/push/pushPlatform';
import {
  resetHandledTaps,
  usePushNotifications,
} from '../../src/push/usePushNotifications';
import { setServices } from '../../src/services/app';
import { useApprovalsStore } from '../../src/stores/approvalsStore';
import { DEVICE_ID, makeServices, tokenPair } from '../helpers/fakeBackend';

const TOKEN: DevicePushToken = { provider: 'fcm', token: 'f'.repeat(140) };

function controllablePlatform(lastTap: PushEvent | null = null) {
  const listeners = {
    tap: new Set<(e: PushEvent) => void>(),
    foreground: new Set<(e: PushEvent) => void>(),
    token: new Set<(t: DevicePushToken) => void>(),
  };
  const add =
    <T,>(set: Set<T>) =>
    (l: T) => {
      set.add(l);
      return () => {
        set.delete(l);
      };
    };
  const platform: PushPlatform = {
    supported: true,
    configureForeground: jest.fn(),
    ensureChannel: jest.fn(async () => undefined),
    getPermission: jest.fn(async () => 'granted' as const),
    requestPermission: jest.fn(async () => 'granted' as const),
    getToken: jest.fn(async () => TOKEN),
    onTokenChange: jest.fn(add(listeners.token)),
    onTap: jest.fn(add(listeners.tap)),
    onForeground: jest.fn(add(listeners.foreground)),
    lastTap: jest.fn(async () => lastTap),
  };
  return { platform, listeners };
}

let ctx: ReturnType<typeof makeServices>;

async function setup(lastTap: PushEvent | null = null) {
  ctx = makeServices();
  await ctx.keys.generateKey();
  await ctx.storage.setDeviceId(DEVICE_ID);
  await ctx.client.acceptTokens(tokenPair(1));
  ctx.backend.on('PATCH /devices/me/push-token', { status: 204 });
  const p = controllablePlatform(lastTap);
  setServices({ ...ctx.services, push: p.platform });
  return p;
}

beforeEach(() => {
  resetHandledTaps();
  useApprovalsStore.getState().reset();
});
afterEach(() => setServices(null));

describe('usePushNotifications', () => {
  it('signed out: does nothing', async () => {
    const { platform } = await setup();
    await renderHook(() => usePushNotifications(false, false));
    expect(platform.onTap).not.toHaveBeenCalled();
    expect(platform.getToken).not.toHaveBeenCalled();
  });

  it('signed in + unlocked: sends the token once, listens for taps, foreground pushes and token changes', async () => {
    const { platform, listeners } = await setup();
    const { unmount } = await renderHook(() =>
      usePushNotifications(true, true),
    );
    await waitFor(() =>
      expect(ctx.backend.calls('PATCH /devices/me/push-token')).toHaveLength(1),
    );
    expect(ctx.backend.calls('PATCH /devices/me/push-token')[0]!.body).toEqual({
      pushProvider: 'fcm',
      pushToken: TOKEN.token,
    });
    expect(platform.configureForeground).toHaveBeenCalled();

    // A push while the app is open marks the list as stale.
    await act(async () =>
      listeners.foreground.forEach((l) => l({ id: 'n-1', challengeId: 'c-1' })),
    );
    expect(useApprovalsStore.getState().incoming).toBe(true);

    // A tap opens the request.
    await act(async () =>
      listeners.tap.forEach((l) => l({ id: 'n-2', challengeId: 'c-2' })),
    );
    expect(useApprovalsStore.getState().openRequestId).toBe('c-2');

    // FCM rotates the token -> one more PATCH.
    await act(async () =>
      listeners.token.forEach((l) =>
        l({ provider: 'fcm', token: 'g'.repeat(140) }),
      ),
    );
    await waitFor(() =>
      expect(ctx.backend.calls('PATCH /devices/me/push-token')).toHaveLength(2),
    );

    await unmount();
    expect(
      listeners.tap.size + listeners.foreground.size + listeners.token.size,
    ).toBe(0);
  });

  it('same token as last time: no PATCH (no biometric prompt on every start)', async () => {
    const { platform } = await setup();
    await ctx.storage.setSentPushToken(`fcm:${TOKEN.token}`);
    await renderHook(() => usePushNotifications(true, true));
    await waitFor(() => expect(platform.getToken).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(ctx.backend.calls('PATCH /devices/me/push-token')).toHaveLength(0);
  });

  it('app locked: taps are still recorded, token sync waits for unlock', async () => {
    const { platform, listeners } = await setup();
    const { rerender } = await renderHook(
      ({ unlocked }: { unlocked: boolean }) =>
        usePushNotifications(true, unlocked),
      {
        initialProps: { unlocked: false },
      },
    );
    expect(platform.getToken).not.toHaveBeenCalled();
    await act(async () =>
      listeners.tap.forEach((l) => l({ id: 'n-3', challengeId: 'c-3' })),
    );
    expect(useApprovalsStore.getState().openRequestId).toBe('c-3');
    await rerender({ unlocked: true });
    await waitFor(() => expect(platform.getToken).toHaveBeenCalled());
  });

  it('cold start from a notification tap: opens that request', async () => {
    await setup({ id: 'n-4', challengeId: 'c-4' });
    await renderHook(() => usePushNotifications(true, true));
    await waitFor(() =>
      expect(useApprovalsStore.getState().openRequestId).toBe('c-4'),
    );
  });
});
