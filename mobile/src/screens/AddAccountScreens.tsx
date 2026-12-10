import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { KeyRound, Link2, Plus, ScanLine } from 'lucide-react-native';
import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { isWebPreview } from '../config/webPreview';
import { parseOtpauthUri, validateAccountLabels, validateManualEntry, type ManualEntryErrors } from '../otp/otpauth';
import { ALGORITHMS, DIGITS, type OtpAccountInput, type OtpAlgorithm, type OtpDigits, type OtpType } from '../otp/types';
import { useSensitiveScreen } from '../security/screenProtection';
import { services } from '../services/app';
import { useVaultStore } from '../stores/vaultStore';
import { AppText, Button, EmptyState, ErrorBanner, InfoBox, LoadingView, Screen, TextField } from '../ui/components';
import { IconPicker } from '../ui/otpComponents';
import { ScreenHeader } from '../ui/kit';
import { useTheme } from '../ui/theme';
import { ICONS } from '../vault/icons';
import { isVaultError } from '../vault/VaultService';

/**
 * Add-account flow (doc 4.4, A4): scan QR / enter key / paste link ->
 * confirm (issuer, name, icon) -> save. Parsed input is staged inside the
 * vault and only an opaque token travels in the route params, so the
 * secret never reaches navigation state, stores or logs.
 */

function useVaultReady(): boolean {
  return useVaultStore((s) => s.status === 'ready');
}

function VaultLocked() {
  return (
    <EmptyState testID="add-locked" title="OneAuth is locked" message="Unlock OneAuth before adding an account." />
  );
}

/** Stage validated input and open the confirm screen. */
function useStageAndConfirm() {
  const router = useRouter();
  return (account: OtpAccountInput): string | null => {
    try {
      const token = services().vault.stage(account);
      router.replace({ pathname: '/add-account/confirm', params: { token } });
      return null;
    } catch (error) {
      return isVaultError(error) ? error.message : 'The account could not be prepared. Try again.';
    }
  };
}

// ------------------------------------------------------------------ chooser

export function AddAccountScreen() {
  const router = useRouter();
  const t = useTheme();
  const ready = useVaultReady();
  const web = isWebPreview();
  if (!ready) {
    return (
      <Screen testID="add-account-screen">
        <VaultLocked />
      </Screen>
    );
  }
  return (
    <Screen testID="add-account-screen">
      <ScreenHeader
        icon={<Plus size={28} color={t.colors.primary} strokeWidth={1.75} />}
        title="Add account"
        subtitle="Turn on 2-step verification (authenticator app) on the website, then use the QR code or setup key it shows."
      />
      {web ? (
        <InfoBox testID="add-web-note">
          <AppText>The camera is not used in the web preview. Paste the setup link instead.</AppText>
        </InfoBox>
      ) : (
        <Button
          label="Scan QR code"
          onPress={() => router.push('/add-account/scan')}
          testID="add-scan"
          icon={<ScanLine size={18} color={t.colors.onPrimary} strokeWidth={2} />}
        />
      )}
      <Button
        label="Enter setup key"
        variant="secondary"
        onPress={() => router.push('/add-account/manual')}
        testID="add-manual"
        icon={<KeyRound size={18} color={t.colors.primary} strokeWidth={2} />}
      />
      <Button
        label="Paste setup link"
        variant="secondary"
        onPress={() => router.push('/add-account/paste')}
        accessibilityHint="For links that start with otpauth://"
        testID="add-paste"
        icon={<Link2 size={18} color={t.colors.primary} strokeWidth={2} />}
      />
    </Screen>
  );
}

// ---------------------------------------------------------------- QR scan

export function ScanQrScreen() {
  useSensitiveScreen('add-account-scan');
  const t = useTheme();
  const router = useRouter();
  const ready = useVaultReady();
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handled = useRef(false);
  const lastRejected = useRef<string | null>(null);
  const stageAndConfirm = useStageAndConfirm();

  if (!ready) {
    return (
      <Screen testID="scan-screen">
        <VaultLocked />
      </Screen>
    );
  }

  const onScanned = (result: BarcodeScanningResult) => {
    if (handled.current || result.data === lastRejected.current) return;
    const parsed = parseOtpauthUri(result.data);
    if (!parsed.ok) {
      lastRejected.current = result.data;
      setError(parsed.error.message);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      return;
    }
    handled.current = true;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    const problem = stageAndConfirm(parsed.account);
    if (problem) {
      handled.current = false;
      setError(problem);
    }
  };

  const alternatives = (
    <Button
      label="Enter setup key instead"
      variant="link"
      onPress={() => router.replace('/add-account/manual')}
      testID="scan-manual"
    />
  );

  if (!permission) {
    return (
      <Screen testID="scan-screen">
        <LoadingView label="Checking camera access" />
      </Screen>
    );
  }

  if (!permission.granted) {
    const blocked = !permission.canAskAgain;
    return (
      <Screen testID="scan-screen">
        <AppText variant="heading">Camera access</AppText>
        {blocked ? (
          <>
            <AppText testID="camera-blocked">
              Camera access is turned off for OneAuth. Turn it on in your phone&apos;s Settings to scan QR codes.
            </AppText>
            <Button label="Open Settings" onPress={() => Linking.openSettings()} testID="camera-open-settings" />
          </>
        ) : (
          <>
            <AppText testID="camera-explain">
              OneAuth uses the camera only to read the QR code. Nothing is recorded or uploaded.
            </AppText>
            <Button label="Allow camera" onPress={() => requestPermission()} testID="camera-allow" />
          </>
        )}
        {alternatives}
      </Screen>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#000000' }} testID="scan-screen">
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        enableTorch={torch}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={onScanned}
      />
      <View
        pointerEvents="box-none"
        style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', padding: t.spacing.lg, gap: t.spacing.lg }]}
      >
        <View
          testID="scan-frame"
          accessibilityLabel="Point the camera at the QR code"
          style={{ width: 240, height: 240, borderWidth: 3, borderColor: '#FFFFFF', borderRadius: t.radius.lg }}
        />
        <AppText style={{ color: '#FFFFFF', textAlign: 'center' }}>Point the camera at the QR code</AppText>
        {error ? (
          <View style={{ backgroundColor: '#FFFFFF', borderRadius: t.radius.md, padding: t.spacing.sm }}>
            <AppText variant="error" testID="scan-error" accessibilityLiveRegion="assertive">
              {error}
            </AppText>
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', gap: t.spacing.md }}>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="Flashlight"
            accessibilityState={{ checked: torch }}
            onPress={() => setTorch((v) => !v)}
            testID="scan-torch"
            style={{ minHeight: t.minTouch, paddingHorizontal: t.spacing.md, justifyContent: 'center', backgroundColor: '#FFFFFF', borderRadius: t.radius.md }}
          >
            <AppText style={{ color: '#111418' }}>{torch ? 'Flashlight on' : 'Flashlight off'}</AppText>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enter setup key instead"
            onPress={() => router.replace('/add-account/manual')}
            testID="scan-manual"
            style={{ minHeight: t.minTouch, paddingHorizontal: t.spacing.md, justifyContent: 'center', backgroundColor: '#FFFFFF', borderRadius: t.radius.md }}
          >
            <AppText style={{ color: '#111418' }}>Enter key</AppText>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

// ------------------------------------------------------------ manual entry

function Choice<T extends string | number>({
  label,
  options,
  value,
  onChange,
  testID,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  testID: string;
}) {
  const t = useTheme();
  return (
    <View style={{ gap: t.spacing.xs }}>
      <AppText variant="small">{label}</AppText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm }} accessibilityRole="radiogroup">
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <Pressable
              key={String(o.value)}
              accessibilityRole="radio"
              accessibilityLabel={`${label}: ${o.label}`}
              accessibilityState={{ selected, checked: selected }}
              onPress={() => onChange(o.value)}
              testID={`${testID}-${o.value}`}
              style={{
                minHeight: t.minTouch,
                paddingHorizontal: t.spacing.md,
                justifyContent: 'center',
                borderRadius: t.radius.md,
                borderWidth: selected ? 2 : 1,
                borderColor: selected ? t.colors.focus : t.colors.border,
                backgroundColor: selected ? t.colors.surfaceAlt : t.colors.surface,
              }}
            >
              <AppText>{o.label}</AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function ManualEntryScreen() {
  useSensitiveScreen('add-account-manual');
  const ready = useVaultReady();
  const [issuer, setIssuer] = useState('');
  const [accountName, setAccountName] = useState('');
  const [secret, setSecret] = useState('');
  const [type, setType] = useState<OtpType>('totp');
  const [algorithm, setAlgorithm] = useState<OtpAlgorithm>('SHA1');
  const [digits, setDigits] = useState<OtpDigits>(6);
  const [period, setPeriod] = useState('');
  const [counter, setCounter] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [errors, setErrors] = useState<ManualEntryErrors>({});
  const [banner, setBanner] = useState<string | null>(null);
  const stageAndConfirm = useStageAndConfirm();

  if (!ready) {
    return (
      <Screen testID="manual-screen">
        <VaultLocked />
      </Screen>
    );
  }

  const submit = () => {
    setBanner(null);
    const result = validateManualEntry({ issuer, accountName, secret, type, algorithm, digits, period, counter });
    if (!result.ok) {
      setErrors(result.errors);
      if (result.errors.period || result.errors.counter) setAdvanced(true);
      return;
    }
    setErrors({});
    const problem = stageAndConfirm(result.account);
    if (problem) setBanner(problem);
    else setSecret('');
  };

  return (
    <Screen testID="manual-screen">
      <AppText variant="heading">Enter setup key</AppText>
      <ErrorBanner message={banner} testID="manual-error" />
      <TextField label="Website or app (issuer)" value={issuer} onChangeText={setIssuer} error={errors.issuer} placeholder="e.g. GitHub" testID="manual-issuer" />
      <TextField label="Account name" value={accountName} onChangeText={setAccountName} error={errors.accountName} placeholder="e.g. you@example.com" testID="manual-account" />
      <TextField
        label="Setup key"
        value={secret}
        onChangeText={setSecret}
        error={errors.secret}
        secret
        hint="The letters and numbers shown under the QR code. Spaces are fine."
        autoCapitalize="characters"
        textContentType="none"
        autoComplete="off"
        importantForAutofill="no"
        testID="manual-secret"
      />
      <Choice
        label="Code type"
        options={[
          { value: 'totp' as const, label: 'Time-based' },
          { value: 'hotp' as const, label: 'Counter-based' },
        ]}
        value={type}
        onChange={setType}
        testID="manual-type"
      />
      <Button
        label={advanced ? 'Hide advanced options' : 'Advanced options'}
        variant="link"
        onPress={() => setAdvanced((v) => !v)}
        testID="manual-advanced"
      />
      {advanced ? (
        <View style={{ gap: 12 }} testID="manual-advanced-fields">
          <Choice
            label="Algorithm"
            options={ALGORITHMS.map((a) => ({ value: a, label: a }))}
            value={algorithm}
            onChange={setAlgorithm}
            testID="manual-algorithm"
          />
          <Choice
            label="Digits"
            options={DIGITS.map((d) => ({ value: d, label: String(d) }))}
            value={digits}
            onChange={setDigits}
            testID="manual-digits"
          />
          {type === 'totp' ? (
            <TextField label="Period (seconds)" value={period} onChangeText={setPeriod} error={errors.period} placeholder="30" keyboardType="number-pad" testID="manual-period" />
          ) : (
            <TextField label="Counter" value={counter} onChangeText={setCounter} error={errors.counter} placeholder="0" keyboardType="number-pad" testID="manual-counter" />
          )}
        </View>
      ) : null}
      <Button label="Continue" onPress={submit} testID="manual-submit" />
    </Screen>
  );
}

// -------------------------------------------------------------- paste link

export function PasteLinkScreen() {
  useSensitiveScreen('add-account-paste');
  const ready = useVaultReady();
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const stageAndConfirm = useStageAndConfirm();

  if (!ready) {
    return (
      <Screen testID="paste-screen">
        <VaultLocked />
      </Screen>
    );
  }

  const submit = () => {
    const parsed = parseOtpauthUri(link);
    if (!parsed.ok) {
      setError(parsed.error.message);
      return;
    }
    setError(null);
    const problem = stageAndConfirm(parsed.account);
    if (problem) setError(problem);
    else setLink('');
  };

  return (
    <Screen testID="paste-screen">
      <AppText variant="heading">Paste setup link</AppText>
      <AppText variant="muted">Paste the link that starts with otpauth:// (some websites show it under the QR code).</AppText>
      <TextField
        label="Setup link"
        value={link}
        onChangeText={(v) => {
          setLink(v);
          setError(null);
        }}
        error={error}
        multiline
        textContentType="none"
        autoComplete="off"
        importantForAutofill="no"
        placeholder="otpauth://totp/..."
        testID="paste-input"
      />
      <Button label="Continue" onPress={submit} disabled={link.trim() === ''} testID="paste-submit" />
    </Screen>
  );
}

// ----------------------------------------------------------------- confirm

export function ConfirmAccountScreen() {
  const t = useTheme();
  const router = useRouter();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const ready = useVaultReady();
  const [initial] = useState(() => (token && ready ? services().vault.preview(token) : null));
  // Re-checked on every render: locking the app drops staged input.
  const preview = token && ready ? services().vault.preview(token) : null;
  const [issuer, setIssuer] = useState(initial?.issuer ?? '');
  const [accountName, setAccountName] = useState(initial?.accountName ?? '');
  const [iconKey, setIconKey] = useState(initial?.suggestedIconKey ?? 'generic');
  const [errors, setErrors] = useState<{ issuer?: string; accountName?: string }>({});
  const [banner, setBanner] = useState<string | null>(null);

  if (!ready) {
    return (
      <Screen testID="confirm-screen">
        <VaultLocked />
      </Screen>
    );
  }

  if (!token || !preview) {
    return (
      <Screen testID="confirm-screen">
        <EmptyState
          testID="confirm-expired"
          title="Nothing to add"
          message="This setup is no longer available (the app was locked). Add the account again."
          action={<Button label="Add account" onPress={() => router.replace('/add-account')} testID="confirm-restart" />}
        />
      </Screen>
    );
  }

  const save = async () => {
    setBanner(null);
    const checked = validateAccountLabels({ issuer, accountName });
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    try {
      await services().vault.commit(token, { issuer, accountName, iconKey });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
      router.dismissTo('/accounts');
    } catch (error) {
      setBanner(isVaultError(error) ? error.message : 'The account could not be saved. Try again.');
    }
  };

  const cancel = () => {
    services().vault.discard(token);
    router.dismissTo('/accounts');
  };

  const dup = preview.duplicateOf;
  return (
    <Screen testID="confirm-screen">
      <AppText variant="heading">Check the account</AppText>
      <ErrorBanner message={banner} testID="confirm-error" />
      {dup ? (
        <InfoBox testID="duplicate-warning">
          <AppText>
            You already have {dup.issuer ? `${dup.issuer} (${dup.accountName})` : dup.accountName}. Saving adds a second entry; remove the old one later if the website replaced it.
          </AppText>
        </InfoBox>
      ) : null}
      <TextField label="Website or app (issuer)" value={issuer} onChangeText={setIssuer} error={errors.issuer} testID="confirm-issuer" />
      <TextField label="Account name" value={accountName} onChangeText={setAccountName} error={errors.accountName} testID="confirm-account" />
      <View style={{ gap: t.spacing.xs }}>
        <AppText variant="small">Icon</AppText>
        <IconPicker value={iconKey} onChange={setIconKey} issuer={issuer} accountName={accountName} options={ICONS} />
      </View>
      <AppText variant="small" testID="confirm-details">
        {preview.type === 'totp'
          ? `Time-based, ${preview.digits} digits, new code every ${preview.period} seconds, ${preview.algorithm}`
          : `Counter-based, ${preview.digits} digits, starts at ${preview.counter}, ${preview.algorithm}`}
      </AppText>
      <Button label="Save account" onPress={save} testID="confirm-save" />
      <Button label="Cancel" variant="link" onPress={cancel} testID="confirm-cancel" />
    </Screen>
  );
}
