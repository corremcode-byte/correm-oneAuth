import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { copySensitive, CLIPBOARD_CLEAR_SECONDS } from '../security/clipboard';
import { useSensitiveScreen } from '../security/screenProtection';
import { useAuthStore } from '../stores/authStore';
import { AppText, Button, Checkbox, EmptyState, InfoBox, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

/**
 * Shows the recovery codes ONCE (after first registration or regeneration).
 * Screenshots are blocked; copy clears the clipboard after 30 s; the user
 * must confirm before continuing; the codes are then dropped from memory.
 */
export default function RecoveryCodesScreen() {
  useSensitiveScreen('recovery-codes');
  const router = useRouter();
  const t = useTheme();
  const codes = useAuthStore((s) => s.recoveryCodesToShow);
  const confirmSaved = useAuthStore((s) => s.confirmRecoveryCodesSaved);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!codes || codes.length === 0) {
    return (
      <Screen testID="recovery-codes-screen">
        <EmptyState
          testID="recovery-codes-none"
          title="Nothing to show"
          message="Recovery codes are shown only once."
          action={<Button label="Continue" onPress={() => router.replace('/')} />}
        />
      </Screen>
    );
  }

  return (
    <Screen testID="recovery-codes-screen">
      <AppText variant="heading">Save your recovery codes</AppText>
      <InfoBox>
        <AppText>
          If you lose this phone, a recovery code is the only way back into
          your account. Each code works once. They will not be shown again.
        </AppText>
      </InfoBox>
      <View
        testID="recovery-codes-list"
        accessibilityLabel="Recovery codes"
        style={{
          padding: t.spacing.md,
          borderRadius: t.radius.md,
          backgroundColor: t.colors.surface,
          gap: t.spacing.xs,
        }}
      >
        {codes.map((code) => (
          <AppText key={code} selectable style={{ fontFamily: 'monospace', fontSize: t.font.title }}>
            {code}
          </AppText>
        ))}
      </View>
      <Button
        label={copied ? `Copied (clipboard clears in ${CLIPBOARD_CLEAR_SECONDS} s)` : 'Copy codes'}
        variant="secondary"
        onPress={async () => {
          await copySensitive(codes.join('\n'));
          setCopied(true);
        }}
        testID="recovery-codes-copy"
      />
      <Checkbox
        label="I have saved these codes in a safe place"
        checked={saved}
        onChange={setSaved}
        testID="recovery-codes-saved"
      />
      <Button
        label="Continue"
        disabled={!saved}
        onPress={() => {
          confirmSaved();
          router.replace('/');
        }}
        testID="recovery-codes-continue"
      />
    </Screen>
  );
}
