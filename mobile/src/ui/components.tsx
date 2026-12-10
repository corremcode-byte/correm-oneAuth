import { AlertCircle, AlertTriangle, Check, Eye, EyeOff, Info } from 'lucide-react-native';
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
 * Scrollable, safe-area aware screen container (Stitch: 20 px page margin,
 * 16 px rhythm). With `onRefresh` it gets pull-to-refresh.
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
    <SafeAreaView style={{ flex: 1, backgroundColor: t.colors.background }} testID={testID}>
      <ScrollView
        contentContainerStyle={{ padding: t.spacing.page, paddingBottom: t.spacing.xl, gap: t.spacing.md }}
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

type Variant = 'body' | 'muted' | 'title' | 'heading' | 'small' | 'error' | 'label' | 'code';

/** Text with the Stitch type scale (Inter; Source Code Pro for `code`). */
export function AppText({ variant = 'body', style, ...rest }: TextProps & { variant?: Variant }) {
  const t = useTheme();
  const spec: Record<Variant, { size: number; family: string; color: string; letterSpacing?: number; lineHeight?: number }> = {
    body: { size: t.font.body, family: t.family.regular, color: t.colors.text, lineHeight: 22 },
    muted: { size: t.font.body, family: t.family.regular, color: t.colors.textMuted, lineHeight: 22 },
    small: { size: t.font.small, family: t.family.regular, color: t.colors.textMuted, lineHeight: 18 },
    label: { size: t.font.label, family: t.family.semibold, color: t.colors.text, lineHeight: 20 },
    title: { size: t.font.title, family: t.family.semibold, color: t.colors.text, letterSpacing: -0.2, lineHeight: 26 },
    heading: { size: t.font.heading, family: t.family.bold, color: t.colors.text, letterSpacing: -0.5, lineHeight: 32 },
    error: { size: t.font.body, family: t.family.regular, color: t.colors.danger, lineHeight: 22 },
    code: { size: t.font.code, family: t.family.code, color: t.colors.text, letterSpacing: 3.5, lineHeight: 38 },
  };
  const s = spec[variant];
  return (
    <Text
      // Dynamic type: never disable font scaling.
      allowFontScaling
      accessibilityRole={variant === 'heading' || variant === 'title' ? 'header' : undefined}
      style={[
        {
          fontSize: s.size,
          fontFamily: s.family,
          color: s.color,
          letterSpacing: s.letterSpacing,
          lineHeight: s.lineHeight,
          fontVariant: variant === 'code' ? ['tabular-nums'] : undefined,
        },
        style,
      ]}
      {...rest}
    />
  );
}

/**
 * Button with a 48 dp minimum target (Stitch: 14 px corners). While
 * `loading` (or after the first press until onPress settles) it ignores
 * further presses: protection against double-tap / duplicate submits.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  accessibilityHint,
  testID,
  icon,
}: {
  label: string;
  onPress: () => void | Promise<unknown>;
  variant?: 'primary' | 'secondary' | 'danger' | 'link';
  disabled?: boolean;
  loading?: boolean;
  accessibilityHint?: string;
  testID?: string;
  /** Optional leading icon (decorative). */
  icon?: ReactNode;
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
        : variant === 'secondary'
          ? t.colors.surfaceAlt
          : 'transparent';
  const fg =
    variant === 'primary'
      ? t.colors.onPrimary
      : variant === 'danger'
        ? t.colors.onDanger
        : variant === 'secondary'
          ? t.colors.text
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
          paddingVertical: variant === 'link' ? 8 : 13,
          paddingHorizontal: variant === 'link' ? 4 : 18,
          backgroundColor: bg,
          borderRadius: t.radius.button,
          borderColor: variant === 'secondary' ? t.colors.hairline : 'transparent',
          borderWidth: variant === 'secondary' ? 1 : 0,
          opacity: isDisabled ? 0.5 : pressed ? 0.85 : 1,
          transform: [{ scale: pressed && !isDisabled ? 0.98 : 1 }],
        },
      ]}
    >
      {isBusy ? (
        <ActivityIndicator color={fg} accessibilityLabel="Loading" />
      ) : (
        <View style={styles.row}>
          {icon ? <View style={{ marginRight: 8 }}>{icon}</View> : null}
          <Text
            allowFontScaling
            style={{ color: fg, fontSize: t.font.label, fontFamily: t.family.semibold }}
          >
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/**
 * Labelled text field (Stitch: 12 px corners, focus ring). Secret fields
 * disable autocorrect / suggestions / keyboard learning (doc 9.1) and
 * support show / hide.
 */
export function TextField({
  label,
  error,
  secret = false,
  hint,
  testID,
  onFocus,
  onBlur,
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
  const [focused, setFocused] = useState(false);
  const borderColor = error ? t.colors.danger : focused ? t.colors.primary : t.colors.border;
  return (
    <View style={{ gap: 6 }}>
      <AppText variant="small" nativeID={`${testID ?? label}-label`} style={{ color: t.colors.text, fontFamily: t.family.medium }}>
        {label}
      </AppText>
      <View
        style={[
          styles.row,
          {
            minHeight: t.minTouch + 4,
            backgroundColor: t.colors.surface,
            borderColor,
            borderWidth: focused || error ? 1.5 : 1,
            borderRadius: t.radius.md,
          },
        ]}
      >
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
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          style={[
            styles.input,
            {
              minHeight: t.minTouch + 2,
              color: t.colors.text,
              fontSize: t.font.body,
              fontFamily: t.family.regular,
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
            {visible ? (
              <EyeOff size={20} color={t.colors.textMuted} strokeWidth={1.75} />
            ) : (
              <Eye size={20} color={t.colors.textMuted} strokeWidth={1.75} />
            )}
          </Pressable>
        ) : null}
      </View>
      {hint && !error ? <AppText variant="small">{hint}</AppText> : null}
      {error ? (
        <AppText variant="error" accessibilityLiveRegion="polite" testID={testID ? `${testID}-error` : undefined} style={{ fontSize: t.font.small }}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

export function ErrorBanner({ message, testID = 'error-banner' }: { message: string | null; testID?: string }) {
  const t = useTheme();
  if (!message) return null;
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 14,
        borderRadius: t.radius.md,
        backgroundColor: t.colors.dangerBg,
        borderWidth: 1,
        borderColor: t.colors.danger,
      }}
    >
      <AlertCircle size={20} color={t.colors.danger} strokeWidth={1.75} />
      <AppText style={{ flex: 1 }}>{message}</AppText>
    </View>
  );
}

export function InfoBox({
  children,
  testID,
  tone = 'info',
}: {
  children: ReactNode;
  testID?: string;
  /** `warning` for things the user should fix (clock drift, offline ...). */
  tone?: 'info' | 'warning';
}) {
  const t = useTheme();
  const warning = tone === 'warning';
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 14,
        borderRadius: t.radius.md,
        backgroundColor: warning ? t.colors.warningBg : t.colors.primaryContainer,
        borderWidth: 1,
        borderColor: warning ? t.colors.warning : t.colors.hairline,
      }}
    >
      {warning ? (
        <AlertTriangle size={20} color={t.colors.warning} strokeWidth={1.75} />
      ) : (
        <Info size={20} color={t.colors.primary} strokeWidth={1.75} />
      )}
      <View style={{ flex: 1, gap: 6 }}>{children}</View>
    </View>
  );
}

export function EmptyState({
  title,
  message,
  action,
  testID,
  icon,
}: {
  title: string;
  message: string;
  action?: ReactNode;
  testID?: string;
  /** Optional illustration icon (decorative). */
  icon?: ReactNode;
}) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ alignItems: 'center', gap: t.spacing.md, paddingVertical: t.spacing.xl }}>
      {icon ? (
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={{
            width: 72,
            height: 72,
            borderRadius: 36,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: t.colors.primaryContainer,
          }}
        >
          {icon}
        </View>
      ) : null}
      <AppText variant="title" style={{ textAlign: 'center' }}>
        {title}
      </AppText>
      <AppText variant="muted" style={{ textAlign: 'center', maxWidth: 320 }}>
        {message}
      </AppText>
      {action}
    </View>
  );
}

export function LoadingView({ label = 'Loading' }: { label?: string }) {
  const t = useTheme();
  return (
    <View style={{ padding: t.spacing.xl, alignItems: 'center' }} accessibilityLabel={label} testID="loading">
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
      style={[styles.row, { minHeight: t.minTouch, gap: 12 }]}
    >
      <View
        style={{
          width: 24,
          height: 24,
          borderRadius: 7,
          borderWidth: 1.5,
          borderColor: checked ? t.colors.primary : t.colors.border,
          backgroundColor: checked ? t.colors.primary : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {checked ? <Check size={16} color={t.colors.onPrimary} strokeWidth={2.5} /> : null}
      </View>
      <AppText style={{ flex: 1 }}>{label}</AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center' },
  input: { flex: 1, paddingHorizontal: 14 },
  toggle: { alignItems: 'center', justifyContent: 'center' },
});
