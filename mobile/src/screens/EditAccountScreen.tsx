import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { isWebPreview } from '../config/webPreview';
import { validateAccountLabels } from '../otp/otpauth';
import { authenticate } from '../security/biometrics';
import { services } from '../services/app';
import { useSettingsStore } from '../stores/settingsStore';
import { useVaultStore } from '../stores/vaultStore';
import { AppText, Button, EmptyState, ErrorBanner, Screen, TextField } from '../ui/components';
import { IconPicker } from '../ui/otpComponents';
import { useTheme } from '../ui/theme';
import { ICONS } from '../vault/icons';
import { isVaultError } from '../vault/VaultService';

/**
 * Edit issuer / name / icon, or remove an account (A5). Removing asks for
 * biometrics/PIN again (doc 9.6) and can be undone for a few seconds from
 * the accounts list.
 */
export default function EditAccountScreen() {
  const t = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const account = useVaultStore((s) => s.accounts.find((a) => a.id === id) ?? null);
  const ready = useVaultStore((s) => s.status === 'ready');
  const lockEnabled = useSettingsStore((s) => s.lockEnabled);
  const [issuer, setIssuer] = useState(account?.issuer ?? '');
  const [accountName, setAccountName] = useState(account?.accountName ?? '');
  const [iconKey, setIconKey] = useState(account?.iconKey ?? 'generic');
  const [errors, setErrors] = useState<{ issuer?: string; accountName?: string }>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!ready || !account) {
    return (
      <Screen testID="edit-screen">
        <EmptyState
          testID="edit-missing"
          title={ready ? 'Account not found' : 'OneAuth is locked'}
          message={ready ? 'This account no longer exists.' : 'Unlock OneAuth to edit accounts.'}
          action={<Button label="Back to accounts" onPress={() => router.dismissTo('/accounts')} testID="edit-back" />}
        />
      </Screen>
    );
  }

  const label = account.issuer ? `${account.issuer} (${account.accountName})` : account.accountName;

  const save = async () => {
    setBanner(null);
    const checked = validateAccountLabels({ issuer, accountName });
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    try {
      await services().vault.update(account.id, { issuer, accountName, iconKey });
      router.back();
    } catch (error) {
      setBanner(isVaultError(error) ? error.message : 'Changes could not be saved. Try again.');
    }
  };

  const remove = async () => {
    setBanner(null);
    if (lockEnabled && !isWebPreview()) {
      const result = await authenticate('Confirm to remove this account');
      if (!result.ok) {
        setBanner(
          result.reason === 'canceled'
            ? 'The account was not removed.'
            : 'Your identity could not be confirmed, so the account was not removed.',
        );
        return;
      }
    }
    try {
      await services().vault.remove(account.id);
      useVaultStore.getState().set({ pendingUndo: { id: account.id, label } });
      router.back();
    } catch (error) {
      setBanner(isVaultError(error) ? error.message : 'The account could not be removed. Try again.');
    }
  };

  return (
    <Screen testID="edit-screen">
      <AppText variant="heading">Edit account</AppText>
      <ErrorBanner message={banner} testID="edit-error" />
      <TextField label="Website or app (issuer)" value={issuer} onChangeText={setIssuer} error={errors.issuer} testID="edit-issuer" />
      <TextField label="Account name" value={accountName} onChangeText={setAccountName} error={errors.accountName} testID="edit-account" />
      <View style={{ gap: t.spacing.xs }}>
        <AppText variant="small">Icon</AppText>
        <IconPicker value={iconKey} onChange={setIconKey} issuer={issuer} accountName={accountName} options={ICONS} />
      </View>
      <Button label="Save changes" onPress={save} testID="edit-save" />

      <View style={{ gap: t.spacing.sm, marginTop: t.spacing.lg }}>
        {confirmDelete ? (
          <View style={{ gap: t.spacing.sm }} testID="delete-confirm-box">
            <AppText>
              Remove {label}? Before removing, make sure you can still sign in to it another way (or turn off its 2-step
              verification first).
            </AppText>
            <Button label="Remove account" variant="danger" onPress={remove} testID="delete-confirm" />
            <Button label="Cancel" variant="link" onPress={() => setConfirmDelete(false)} testID="delete-cancel" />
          </View>
        ) : (
          <Button label="Remove account" variant="danger" onPress={() => setConfirmDelete(true)} testID="edit-delete" />
        )}
      </View>
    </Screen>
  );
}
