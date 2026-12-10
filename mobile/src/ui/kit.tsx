import { ChevronRight, Search, X } from 'lucide-react-native';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { useReducedMotion } from '../otp/ringClock';
import { AppText } from './components';
import { useTheme, type Theme } from './theme';

/**
 * Stitch building blocks (React Native, not the Stitch HTML): cards,
 * badges, list rows, icon buttons, FAB, bottom sheet, dialog, skeleton
 * and segmented OTP boxes. Every interactive element has a 48 dp target
 * and an accessibility label.
 */

export function cardShadow(t: Theme): ViewStyle {
  return t.dark
    ? { shadowColor: '#000', shadowOpacity: 0.24, shadowRadius: 24, shadowOffset: { width: 0, height: 8 }, elevation: 3 }
    : { shadowColor: '#1E242B', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 1 };
}

/** Surface card: 20 px corners, 1 px hairline, soft depth shadow. */
export function Card({
  children,
  testID,
  tone = 'default',
  style,
}: {
  children: ReactNode;
  testID?: string;
  tone?: 'default' | 'danger' | 'primary' | 'warning';
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const borderColor =
    tone === 'danger' ? t.colors.danger : tone === 'primary' ? t.colors.primary : tone === 'warning' ? t.colors.warning : t.colors.hairline;
  return (
    <View
      testID={testID}
      style={[
        {
          backgroundColor: t.colors.surface,
          borderRadius: t.radius.card,
          borderWidth: 1,
          borderColor,
          padding: t.spacing.md + 4,
          gap: t.spacing.gutter,
        },
        cardShadow(t),
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** Small status pill (Active / Expired / This device / Pending ...). */
export function Badge({
  label,
  tone = 'neutral',
  testID,
  icon,
}: {
  label: string;
  tone?: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  testID?: string;
  icon?: ReactNode;
}) {
  const t = useTheme();
  const palette = {
    neutral: { bg: t.colors.surfaceAlt, fg: t.colors.textMuted },
    primary: { bg: t.colors.primaryContainer, fg: t.colors.onPrimaryContainer },
    success: { bg: t.colors.successBg, fg: t.colors.success },
    warning: { bg: t.colors.warningBg, fg: t.colors.warning },
    danger: { bg: t.colors.dangerBg, fg: t.colors.danger },
  }[tone];
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 3,
        borderRadius: t.radius.full,
        backgroundColor: palette.bg,
      }}
    >
      {icon}
      <AppText variant="small" style={{ color: palette.fg, fontFamily: t.family.semibold, fontSize: 12, lineHeight: 16 }}>
        {label}
      </AppText>
    </View>
  );
}

/** Uppercase section label above a group (Stitch settings / devices). */
export function SectionLabel({ children, testID }: { children: string; testID?: string }) {
  const t = useTheme();
  return (
    <AppText
      variant="small"
      testID={testID}
      accessibilityRole="header"
      style={{ fontFamily: t.family.semibold, letterSpacing: 0.8, textTransform: 'uppercase', fontSize: 12, marginTop: t.spacing.sm }}
    >
      {children}
    </AppText>
  );
}

/** Tappable settings-style row: leading icon, title, subtitle, trailing. */
export function ListRow({
  title,
  subtitle,
  icon,
  trailing,
  onPress,
  testID,
  accessibilityLabel,
  accessibilityHint,
  danger = false,
  disabled = false,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  danger?: boolean;
  disabled?: boolean;
}) {
  const t = useTheme();
  const body = (
    <>
      {icon ? (
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={{
            width: 40,
            height: 40,
            borderRadius: t.radius.md,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: danger ? t.colors.dangerBg : t.colors.surfaceAlt,
          }}
        >
          {icon}
        </View>
      ) : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <AppText variant="label" style={danger ? { color: t.colors.danger } : undefined}>
          {title}
        </AppText>
        {subtitle ? <AppText variant="small">{subtitle}</AppText> : null}
      </View>
      {trailing ?? (onPress ? <ChevronRight size={20} color={t.colors.textMuted} strokeWidth={1.75} /> : null)}
    </>
  );
  const style: ViewStyle = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.gutter,
    minHeight: t.minTouch + 12,
    paddingVertical: 10,
  };
  if (!onPress) {
    return (
      <View style={style} testID={testID} accessible accessibilityLabel={accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [style, { opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }]}
    >
      {body}
    </Pressable>
  );
}

/** 1 px divider inside cards. */
export function Divider() {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth * 2, backgroundColor: t.colors.hairline }} />;
}

/** Square icon button with a 48 dp target. */
export function IconButton({
  icon,
  label,
  onPress,
  testID,
  disabled = false,
  variant = 'tonal',
  accessibilityHint,
}: {
  icon: ReactNode;
  label: string;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
  variant?: 'tonal' | 'plain';
  accessibilityHint?: string;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      hitSlop={4}
      style={({ pressed }) => ({
        width: t.minTouch,
        height: t.minTouch,
        borderRadius: t.radius.button,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: variant === 'tonal' ? t.colors.surfaceAlt : 'transparent',
        borderWidth: variant === 'tonal' ? 1 : 0,
        borderColor: t.colors.hairline,
        opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
      })}
    >
      {icon}
    </Pressable>
  );
}

/** Floating action button (bottom-right, 56 dp). */
export function Fab({
  icon,
  label,
  onPress,
  testID,
  accessibilityHint,
  bottom = 24,
}: {
  icon: ReactNode;
  label: string;
  onPress: () => void;
  testID?: string;
  accessibilityHint?: string;
  bottom?: number;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        {
          position: 'absolute',
          right: t.spacing.page,
          bottom,
          width: 56,
          height: 56,
          borderRadius: t.radius.button + 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: t.colors.primary,
          transform: [{ scale: pressed ? 0.95 : 1 }],
        },
        { shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 6 },
      ]}
    >
      {icon}
    </Pressable>
  );
}

/** Pulsing placeholder block; static when "reduce motion" is on. */
export function Skeleton({
  width,
  height = 16,
  radius,
  testID,
}: {
  width: number | `${number}%`;
  height?: number;
  radius?: number;
  testID?: string;
}) {
  const t = useTheme();
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (reduced) {
      opacity.setValue(1);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.45, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
        Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity, reduced]);
  return (
    <Animated.View
      testID={testID}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{ width, height, borderRadius: radius ?? t.radius.sm, backgroundColor: t.colors.surfaceHigh, opacity }}
    />
  );
}

/** Code-card skeleton for the codes list while the vault opens. */
export function CodeCardSkeleton({ testID }: { testID?: string }) {
  const t = useTheme();
  return (
    <Card testID={testID}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.gutter }}>
        <Skeleton width={44} height={44} radius={t.radius.button} />
        <View style={{ flex: 1, gap: 8 }}>
          <Skeleton width={96} height={14} />
          <Skeleton width={160} height={12} />
        </View>
        <Skeleton width={28} height={28} radius={14} />
      </View>
      <Skeleton width={150} height={30} />
    </Card>
  );
}

/**
 * Bottom sheet (Modal). Closes on the scrim, the close button and the
 * Android back button.
 */
export function Sheet({
  visible,
  onClose,
  title,
  children,
  testID,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={[StyleSheet.absoluteFill, { backgroundColor: t.colors.scrim }]}
          testID={testID ? `${testID}-scrim` : undefined}
        />
        <View
          testID={testID}
          accessibilityViewIsModal
          style={{
            backgroundColor: t.colors.surface,
            borderTopLeftRadius: t.radius.xl,
            borderTopRightRadius: t.radius.xl,
            borderWidth: 1,
            borderColor: t.colors.hairline,
            padding: t.spacing.page,
            paddingBottom: t.spacing.xl,
            gap: t.spacing.gutter,
          }}
        >
          <View style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: t.colors.border, opacity: 0.6 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <AppText variant="title">{title}</AppText>
            <IconButton icon={<X size={20} color={t.colors.textMuted} />} label="Close" variant="plain" onPress={onClose} />
          </View>
          {children}
        </View>
      </View>
    </Modal>
  );
}

/** Centered confirm dialog (Modal) with a scrim. */
export function Dialog({
  visible,
  onClose,
  title,
  message,
  actions,
  testID,
  icon,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  message?: string;
  actions: ReactNode;
  testID?: string;
  icon?: ReactNode;
}) {
  const t = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: t.spacing.page }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={[StyleSheet.absoluteFill, { backgroundColor: t.colors.scrim }]}
        />
        <View
          testID={testID}
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={[
            {
              width: '100%',
              maxWidth: 400,
              backgroundColor: t.colors.surface,
              borderRadius: t.radius.xl,
              borderWidth: 1,
              borderColor: t.colors.hairline,
              padding: t.spacing.lg,
              gap: t.spacing.md,
            },
            cardShadow(t),
          ]}
        >
          {icon}
          <AppText variant="title">{title}</AppText>
          {message ? <AppText variant="muted">{message}</AppText> : null}
          <View style={{ gap: t.spacing.sm }}>{actions}</View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * Six segmented digit boxes (Stitch email OTP). ONE real TextInput sits on
 * top of the boxes, so paste, SMS / email one-time-code autofill, screen
 * readers and tests all see a single field with the full value.
 */
export function OtpBoxes({
  label,
  value,
  onChangeText,
  length = 6,
  error,
  testID,
  onSubmitEditing,
  hideLabel = false,
  ...input
}: Omit<TextInputProps, 'value' | 'onChangeText'> & {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  length?: number;
  error?: string | null;
  testID?: string;
  /** Visually hide the label (it stays the field's accessibility label). */
  hideLabel?: boolean;
}) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  const digits = useMemo(() => Array.from({ length }, (_, i) => value[i] ?? ''), [length, value]);
  const active = Math.min(value.length, length - 1);
  return (
    <View style={{ gap: 6 }}>
      {hideLabel ? null : (
        <AppText variant="small" style={{ color: t.colors.text, fontFamily: t.family.medium }}>
          {label}
        </AppText>
      )}
      <View style={{ position: 'relative' }}>
        <View
          style={{ flexDirection: 'row', gap: 8, justifyContent: 'space-between' }}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          {digits.map((d, i) => {
            const isActive = focused && i === active;
            return (
              <View
                key={i}
                testID={testID ? `${testID}-box-${i}` : undefined}
                style={{
                  flex: 1,
                  maxWidth: 52,
                  height: 58,
                  borderRadius: t.radius.md,
                  borderWidth: isActive || error ? 1.5 : 1,
                  borderColor: error ? t.colors.danger : isActive ? t.colors.primary : d ? t.colors.border : t.colors.hairline,
                  backgroundColor: t.colors.surface,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <AppText style={{ fontFamily: t.family.code, fontSize: 24, color: t.colors.text }}>{d}</AppText>
              </View>
            );
          })}
        </View>
        <TextInput
          accessibilityLabel={label}
          accessibilityHint={`${length} digits`}
          value={value}
          onChangeText={onChangeText}
          maxLength={length}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          autoCorrect={false}
          spellCheck={false}
          caretHidden
          selectionColor="transparent"
          testID={testID}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmitEditing={onSubmitEditing}
          style={[StyleSheet.absoluteFill, { color: 'transparent', opacity: Platform.OS === 'web' ? 0.01 : 0.02, fontSize: 1 }]}
          {...input}
        />
      </View>
      {error ? (
        <AppText variant="error" accessibilityLiveRegion="polite" testID={testID ? `${testID}-error` : undefined} style={{ fontSize: t.font.small }}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

/** Screen title block (Stitch: headline + supporting text, optional icon tile). */
export function ScreenHeader({
  title,
  subtitle,
  icon,
  eyebrow,
  testID,
}: {
  title: string;
  subtitle?: ReactNode;
  icon?: ReactNode;
  eyebrow?: string;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ gap: t.spacing.sm, marginBottom: t.spacing.xs }}>
      {icon ? (
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={{
            width: 56,
            height: 56,
            borderRadius: t.radius.lg - 2,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: t.colors.primaryContainer,
            marginBottom: t.spacing.xs,
          }}
        >
          {icon}
        </View>
      ) : null}
      {eyebrow ? (
        <AppText variant="small" style={{ fontFamily: t.family.semibold, color: t.colors.primary }}>
          {eyebrow}
        </AppText>
      ) : null}
      <AppText variant="heading">{title}</AppText>
      {typeof subtitle === 'string' ? <AppText variant="muted">{subtitle}</AppText> : subtitle}
    </View>
  );
}

/** Search bar (Stitch searchbar-standard): icon + field, label for a11y. */
export function SearchField({
  label,
  value,
  onChangeText,
  placeholder,
  testID,
  ...input
}: Omit<TextInputProps, 'value' | 'onChangeText'> & {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  testID?: string;
}) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: t.minTouch + 4,
        paddingHorizontal: 14,
        borderRadius: t.radius.button,
        backgroundColor: t.colors.surface,
        borderWidth: focused ? 1.5 : 1,
        borderColor: focused ? t.colors.primary : t.colors.hairline,
      }}
    >
      <Search size={20} color={t.colors.textMuted} strokeWidth={1.75} />
      <TextInput
        accessibilityLabel={label}
        accessibilityRole="search"
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={t.colors.textMuted}
        autoCorrect={false}
        autoCapitalize="none"
        spellCheck={false}
        allowFontScaling
        testID={testID}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{ flex: 1, minHeight: t.minTouch, color: t.colors.text, fontSize: t.font.body, fontFamily: t.family.regular }}
        {...input}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          onPress={() => onChangeText('')}
          testID={testID ? `${testID}-clear` : undefined}
          style={{ minWidth: t.minTouch, minHeight: t.minTouch, alignItems: 'center', justifyContent: 'center', marginRight: -10 }}
        >
          <X size={18} color={t.colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Full-screen status layout: icon tile, title, message, actions. */
export function StatusHero({
  icon,
  title,
  message,
  children,
  tone = 'primary',
  testID,
}: {
  icon: ReactNode;
  title: string;
  message?: string;
  children?: ReactNode;
  tone?: 'primary' | 'danger' | 'warning' | 'success';
  testID?: string;
}) {
  const t = useTheme();
  const bg = { primary: t.colors.primaryContainer, danger: t.colors.dangerBg, warning: t.colors.warningBg, success: t.colors.successBg }[tone];
  return (
    <View testID={testID} style={{ alignItems: 'center', gap: t.spacing.md, paddingVertical: t.spacing.lg }}>
      <View
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={{ width: 88, height: 88, borderRadius: t.radius.xl, alignItems: 'center', justifyContent: 'center', backgroundColor: bg }}
      >
        {icon}
      </View>
      <AppText variant="heading" style={{ textAlign: 'center' }}>
        {title}
      </AppText>
      {message ? (
        <AppText variant="muted" style={{ textAlign: 'center', maxWidth: 340 }}>
          {message}
        </AppText>
      ) : null}
      {children}
    </View>
  );
}
