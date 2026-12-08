import { useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type TextProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from './theme';

/**
 * Scrollable, safe-area aware screen container. With `onRefresh` it gets
 * pull-to-refresh.
 */
export function Screen({
  children,
  testID,
  refreshing,
  onRefresh,
}: {
  children: ReactNode;
  testID?: string;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const t = useTheme();
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: t.colors.background }}
      testID={testID}
    >
      <ScrollView
        contentContainerStyle={{ padding: t.spacing.lg, gap: t.spacing.md }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing ?? false}
              onRefresh={onRefresh}
              tintColor={t.colors.primary}
              testID={testID ? `${testID}-refresh` : undefined}
            />
          ) : undefined
        }
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

type Variant = 'body' | 'muted' | 'title' | 'heading' | 'small' | 'error';

export function AppText({
  variant = 'body',
  style,
  ...rest
}: TextProps & { variant?: Variant }) {
  const t = useTheme();
  const sizes: Record<Variant, number> = {
    body: t.font.body,
    muted: t.font.body,
    small: t.font.small,
    title: t.font.title,
    heading: t.font.heading,
    error: t.font.body,
  };
  const color =
    variant === 'muted' || variant === 'small'
      ? t.colors.textMuted
      : variant === 'error'
        ? t.colors.danger
        : t.colors.text;
  return (
    <Text
      // Dynamic type: never disable font scaling.
      allowFontScaling
      accessibilityRole={variant === 'heading' || variant === 'title' ? 'header' : undefined}
      style={[
        {
          fontSize: sizes[variant],
          color,
          fontWeight: variant === 'heading' || variant === 'title' ? '700' : '400',
        },
        style,
      ]}
      {...rest}
    />
  );
}

/**
 * Button with a 48pt minimum target. While `loading` (or after the first
 * press until onPress settles) it ignores further presses: protection
 * against double-tap / duplicate submits.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  accessibilityHint,
  testID,
}: {
  label: string;
  onPress: () => void | Promise<unknown>;
  variant?: 'primary' | 'secondary' | 'danger' | 'link';
  disabled?: boolean;
  loading?: boolean;
  accessibilityHint?: string;
  testID?: string;
}) {
  const t = useTheme();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const isBusy = loading || busy;
  const isDisabled = disabled || isBusy;

  const handlePress = async () => {
    if (isDisabled || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await onPress();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const bg =
    variant === 'primary'
      ? t.colors.primary
      : variant === 'danger'
        ? t.colors.danger
        : 'transparent';
  const fg =
    variant === 'primary'
      ? t.colors.onPrimary
      : variant === 'danger'
        ? t.colors.onDanger
        : t.colors.primary;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: isBusy }}
      disabled={isDisabled}
      onPress={handlePress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        {
          minHeight: t.minTouch,
          backgroundColor: bg,
          borderRadius: t.radius.md,
          borderColor: variant === 'secondary' ? t.colors.border : 'transparent',
          borderWidth: variant === 'secondary' ? 1 : 0,
          opacity: isDisabled ? 0.55 : pressed ? 0.85 : 1,
        },
      ]}
    >
      {isBusy ? (
        <ActivityIndicator color={fg} accessibilityLabel="Loading" />
      ) : (
        <Text
          allowFontScaling
          style={{
            color: fg,
            fontSize: t.font.body,
            fontWeight: '600',
            textDecorationLine: variant === 'link' ? 'underline' : 'none',
          }}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/**
 * Labelled text field. Secret fields disable autocorrect / suggestions /
 * keyboard learning (doc 9.1) and support show/hide.
 */
export function TextField({
  label,
  error,
  secret = false,
  hint,
  testID,
  ...input
}: TextInputProps & {
  label: string;
  error?: string | null;
  secret?: boolean;
  hint?: string;
  testID?: string;
}) {
  const t = useTheme();
  const [visible, setVisible] = useState(false);
  return (
    <View style={{ gap: t.spacing.xs }}>
      <AppText variant="small" nativeID={`${testID ?? label}-label`}>
        {label}
      </AppText>
      <View style={styles.row}>
        <TextInput
          accessibilityLabel={label}
          accessibilityLabelledBy={`${testID ?? label}-label`}
          accessibilityHint={hint}
          allowFontScaling
          autoCorrect={false}
          autoCapitalize="none"
          spellCheck={false}
          secureTextEntry={secret && !visible}
          // Keep secrets out of keyboard learning / autofill suggestions.
          {...(secret
            ? { textContentType: 'password' as const, autoComplete: 'password' as const, importantForAutofill: 'yes' as const }
            : {})}
          placeholderTextColor={t.colors.textMuted}
          testID={testID}
          style={[
            styles.input,
            {
              minHeight: t.minTouch,
              color: t.colors.text,
              backgroundColor: t.colors.surface,
              borderColor: error ? t.colors.danger : t.colors.border,
              borderRadius: t.radius.md,
              fontSize: t.font.body,
            },
          ]}
          {...input}
        />
        {secret ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={visible ? `Hide ${label}` : `Show ${label}`}
            onPress={() => setVisible((v) => !v)}
            style={[styles.toggle, { minHeight: t.minTouch, minWidth: t.minTouch }]}
            testID={testID ? `${testID}-toggle` : undefined}
          >
            <AppText variant="small">{visible ? 'Hide' : 'Show'}</AppText>
          </Pressable>
        ) : null}
      </View>
      {hint && !error ? <AppText variant="small">{hint}</AppText> : null}
      {error ? (
        <AppText
          variant="error"
          accessibilityLiveRegion="polite"
          testID={testID ? `${testID}-error` : undefined}
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

export function ErrorBanner({
  message,
  testID = 'error-banner',
}: {
  message: string | null;
  testID?: string;
}) {
  const t = useTheme();
  if (!message) return null;
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      testID={testID}
      style={{
        padding: t.spacing.md,
        borderRadius: t.radius.md,
        backgroundColor: t.colors.surfaceAlt,
        borderLeftWidth: 4,
        borderLeftColor: t.colors.danger,
      }}
    >
      <AppText>{message}</AppText>
    </View>
  );
}

export function InfoBox({ children, testID }: { children: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <View
      testID={testID}
      style={{
        padding: t.spacing.md,
        borderRadius: t.radius.md,
        backgroundColor: t.colors.warningBg,
      }}
    >
      {children}
    </View>
  );
}

export function EmptyState({
  title,
  message,
  action,
  testID,
}: {
  title: string;
  message: string;
  action?: ReactNode;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <View
      testID={testID}
      style={{ alignItems: 'center', gap: t.spacing.md, paddingVertical: t.spacing.xl }}
    >
      <AppText variant="title" style={{ textAlign: 'center' }}>
        {title}
      </AppText>
      <AppText variant="muted" style={{ textAlign: 'center' }}>
        {message}
      </AppText>
      {action}
    </View>
  );
}

export function LoadingView({ label = 'Loading' }: { label?: string }) {
  const t = useTheme();
  return (
    <View
      style={{ padding: t.spacing.xl, alignItems: 'center' }}
      accessibilityLabel={label}
      testID="loading"
    >
      <ActivityIndicator color={t.colors.primary} />
    </View>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  testID,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      onPress={() => onChange(!checked)}
      testID={testID}
      style={[styles.row, { minHeight: t.minTouch, gap: t.spacing.sm }]}
    >
      <View
        style={{
          width: 24,
          height: 24,
          borderRadius: 4,
          borderWidth: 2,
          borderColor: checked ? t.colors.primary : t.colors.border,
          backgroundColor: checked ? t.colors.primary : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {checked ? <Text style={{ color: t.colors.onPrimary }}>✓</Text> : null}
      </View>
      <AppText style={{ flex: 1 }}>{label}</AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  input: { flex: 1, borderWidth: 1, paddingHorizontal: 12 },
  toggle: { alignItems: 'center', justifyContent: 'center', marginLeft: 8 },
});
