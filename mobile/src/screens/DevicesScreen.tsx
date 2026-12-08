import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import type { DeviceView } from '../api/schemas';
import { userMessage } from '../features/errors/messages';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import {
  AppText,
  Button,
  EmptyState,
  ErrorBanner,
  LoadingView,
  Screen,
} from '../ui/components';
import { useTheme } from '../ui/theme';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; devices: DeviceView[] };

const LEVEL_LABEL: Record<string, string> = {
  secure_enclave: 'Secure Enclave',
  strongbox: 'StrongBox',
  tee: 'Secure hardware (TEE)',
  software: 'Software key',
};

/** Device list + remove (DELETE /devices/:id is device-signed). */
export default function DevicesScreen() {
  const t = useTheme();
  const currentDeviceId = useAuthStore((s) => s.deviceId);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // The result is applied from promise callbacks only (no synchronous
  // setState in the mount effect; the initial state is already 'loading').
  const fetchDevices = useCallback(
    (isActive: () => boolean = () => true) =>
      services()
        .api.listDevices()
        .then(
          ({ devices }) => {
            if (isActive()) {
              setState({ kind: 'loaded', devices: devices.filter((d) => d.status === 'active') });
            }
          },
          (error: unknown) => {
            if (isActive()) setState({ kind: 'error', message: userMessage(error) });
          },
        ),
    [],
  );

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    await fetchDevices();
  }, [fetchDevices]);

  useEffect(() => {
    let active = true;
    void fetchDevices(() => active);
    return () => {
      active = false;
    };
  }, [fetchDevices]);

  const remove = async (id: string) => {
    setBanner(null);
    try {
      await services().api.removeDevice(id);
      setConfirmId(null);
      await load();
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="devices-screen">
      <AppText variant="heading">My devices</AppText>
      <ErrorBanner message={banner} />
      {state.kind === 'loading' ? <LoadingView label="Loading devices" /> : null}
      {state.kind === 'error' ? (
        <>
          <ErrorBanner message={state.message} testID="devices-error" />
          <Button label="Try again" variant="secondary" onPress={load} testID="devices-retry" />
        </>
      ) : null}
      {state.kind === 'loaded' && state.devices.length === 0 ? (
        <EmptyState testID="devices-empty" title="No devices" message="No active devices on this account." />
      ) : null}
      {state.kind === 'loaded'
        ? state.devices.map((d) => {
            const isCurrent = d.id === currentDeviceId;
            const name = d.displayName ?? d.model ?? 'Unknown device';
            return (
              <View
                key={d.id}
                testID={`device-${d.id}`}
                style={{
                  padding: t.spacing.md,
                  borderRadius: t.radius.md,
                  backgroundColor: t.colors.surface,
                  gap: t.spacing.xs,
                }}
              >
                <AppText variant="title">
                  {name}
                  {isCurrent ? ' (this phone)' : ''}
                </AppText>
                <AppText variant="small">
                  {d.platform} {d.osVersion ?? ''} · {LEVEL_LABEL[d.keyHardwareLevel] ?? d.keyHardwareLevel}
                </AppText>
                {d.lastSeenAt ? (
                  <AppText variant="small">
                    Last used {new Date(d.lastSeenAt).toLocaleString()}
                  </AppText>
                ) : null}
                {isCurrent ? (
                  <AppText variant="small">To remove this phone, sign out in Settings.</AppText>
                ) : confirmId === d.id ? (
                  <>
                    <AppText>Remove {name}? It will be signed out.</AppText>
                    <Button
                      label="Remove device"
                      variant="danger"
                      onPress={() => remove(d.id)}
                      testID={`device-remove-confirm-${d.id}`}
                    />
                    <Button label="Cancel" variant="link" onPress={() => setConfirmId(null)} />
                  </>
                ) : (
                  <Button
                    label={`Remove ${name}`}
                    variant="secondary"
                    onPress={() => setConfirmId(d.id)}
                    testID={`device-remove-${d.id}`}
                  />
                )}
              </View>
            );
          })
        : null}
    </Screen>
  );
}
