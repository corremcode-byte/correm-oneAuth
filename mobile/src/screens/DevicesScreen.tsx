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
  TextField,
} from '../ui/components';
import { Smartphone } from 'lucide-react-native';
import { Badge, cardShadow } from '../ui/kit';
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

const ATTESTATION_LABEL: Record<string, string> = {
  passed: 'App check passed',
  failed: 'App check failed',
  not_checked: 'App check not done',
  unavailable: 'App check unavailable',
};

export const DEVICE_NAME_MAX = 64;

/** Same rule as the backend renameDeviceSchema: 1..64, no control characters. */
export function validateDeviceName(value: string): string | null {
  const name = value.trim();
  if (name.length === 0) return 'Enter a name.';
  if ([...name].length > DEVICE_NAME_MAX) return `Use at most ${DEVICE_NAME_MAX} characters.`;
  const control = [...name].some((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });
  if (control) return 'Use letters, numbers and spaces only.';
  return null;
}

/**
 * Device list (doc 3.17 / 4.9): this-phone badge, platform, key protection,
 * app check, last used; rename (PATCH, device-signed) and remove (DELETE,
 * device-signed). The removed phone wipes itself on its next call.
 */
export default function DevicesScreen() {
  const t = useTheme();
  const currentDeviceId = useAuthStore((s) => s.deviceId);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string; error: string | null } | null>(null);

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
    setNotice(null);
    try {
      await services().api.removeDevice(id);
      setConfirmId(null);
      setNotice('The device was removed. It will erase its OneAuth data the next time it connects.');
      await load();
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  const saveName = async () => {
    if (!renaming) return;
    const error = validateDeviceName(renaming.value);
    if (error) {
      setRenaming({ ...renaming, error });
      return;
    }
    setBanner(null);
    setNotice(null);
    try {
      await services().api.renameDevice(renaming.id, renaming.value.trim());
      setRenaming(null);
      setNotice('Device renamed.');
      await load();
    } catch (err) {
      setBanner(userMessage(err));
    }
  };

  return (
    <Screen testID="devices-screen">
      <AppText variant="heading">My devices</AppText>
      <ErrorBanner message={banner} />
      {notice ? (
        <AppText testID="devices-notice" accessibilityLiveRegion="polite">
          {notice}
        </AppText>
      ) : null}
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
            const isCurrent = d.isCurrent ?? d.id === currentDeviceId;
            const name = d.displayName ?? d.model ?? 'Unknown device';
            return (
              <View
                key={d.id}
                testID={`device-${d.id}`}
                style={[
                  {
                    padding: t.spacing.md + 4,
                    borderRadius: t.radius.card,
                    backgroundColor: t.colors.surface,
                    borderWidth: 1,
                    borderColor: isCurrent ? t.colors.primary : t.colors.hairline,
                    gap: t.spacing.xs,
                  },
                  cardShadow(t),
                ]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.gutter }}>
                  <View
                    importantForAccessibility="no-hide-descendants"
                    accessibilityElementsHidden
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: t.radius.button,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: t.colors.primaryContainer,
                    }}
                  >
                    <Smartphone size={22} color={t.colors.primary} strokeWidth={1.75} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <AppText variant="title" numberOfLines={1}>
                      {name}
                    </AppText>
                    {isCurrent ? <Badge label="This phone" tone="primary" testID={`device-current-${d.id}`} /> : null}
                  </View>
                </View>
                <AppText variant="small">
                  {d.platform === 'ios' ? 'iPhone' : d.platform === 'android' ? 'Android' : d.platform} {d.osVersion ?? ''}
                  {d.model ? ` · ${d.model}` : ''}
                </AppText>
                <AppText variant="small" testID={`device-security-${d.id}`}>
                  {LEVEL_LABEL[d.keyHardwareLevel] ?? d.keyHardwareLevel} ·{' '}
                  {ATTESTATION_LABEL[d.attestationStatus] ?? d.attestationStatus}
                </AppText>
                {d.lastSeenAt ? (
                  <AppText variant="small">
                    Last used {new Date(d.lastSeenAt).toLocaleString()}
                  </AppText>
                ) : null}
                {renaming?.id === d.id ? (
                  <View style={{ gap: t.spacing.sm }}>
                    <TextField
                      label="Device name"
                      value={renaming.value}
                      onChangeText={(value) => setRenaming({ ...renaming, value, error: null })}
                      maxLength={DEVICE_NAME_MAX + 10}
                      error={renaming.error}
                      testID={`device-name-input-${d.id}`}
                    />
                    <Button label="Save name" onPress={saveName} testID={`device-name-save-${d.id}`} />
                    <Button label="Cancel" variant="link" onPress={() => setRenaming(null)} />
                  </View>
                ) : (
                  <Button
                    label={`Rename ${name}`}
                    variant="link"
                    onPress={() => setRenaming({ id: d.id, value: d.displayName ?? d.model ?? '', error: null })}
                    testID={`device-rename-${d.id}`}
                  />
                )}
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
