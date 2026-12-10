import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { copySensitive, CLIPBOARD_CLEAR_SECONDS } from '../security/clipboard';
import { useSensitiveScreen } from '../security/screenProtection';
import { useAuthStore } from '../stores/authStore';
import { Copy, LifeBuoy } from 'lucide-react-native';
import { AppText, Button, Checkbox, EmptyState, InfoBox, Screen } from '../ui/components';
import { ScreenHeader } from '../ui/kit';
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
      <ScreenHeader
        icon={<LifeBuoy size={28} color={t.colors.primary} strokeWidth={1.75} />}
        title="Save your recovery codes"
      />
      <InfoBox tone="warning">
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
          borderRadius: t.radius.card,
          backgroundColor: t.colors.surface,
          borderWidth: 1,
          borderColor: t.colors.hairline,
          flexDirection: 'row',
          flexWrap: 'wrap',
          rowGap: t.spacing.sm,
          columnGap: t.spacing.sm,
        }}
      >
        {codes.map((code, i) => (
          <View
            key={code}
            style={{
              flexGrow: 1,
              flexBasis: '45%',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderRadius: t.radius.md,
              backgroundColor: t.colors.surfaceAlt,
            }}
          >
            <AppText variant="small" style={{ fontVariant: ['tabular-nums'], minWidth: 18 }} accessibilityElementsHidden importantForAccessibility="no">
              {i + 1}.
            </AppText>
            <AppText selectable style={{ fontFamily: t.family.code, fontSize: 16, letterSpacing: 0.5 }}>
              {code}
            </AppText>
          </View>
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
        icon={<Copy size={16} color={t.colors.primary} strokeWidth={2} />}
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
