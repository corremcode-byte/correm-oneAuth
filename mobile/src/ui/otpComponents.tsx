import { CheckCircle2 } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import { useRingPhase } from '../otp/ringClock';
import { iconFor, initialOf } from '../vault/icons';
import { AppText } from './components';
import { useTheme } from './theme';

/** Seconds at or below which the countdown turns red (A5). */
export const COUNTDOWN_WARNING_SECONDS = 5;

/**
 * Account identity tile (Stitch: 44 px, 14 px corners). We keep our colour
 * + initial icons (Stitch shows brand glyphs; we have no brand assets).
 */
export function AccountIcon({
  iconKey,
  issuer,
  accountName,
  size = 44,
  testID,
}: {
  iconKey: string;
  issuer: string;
  accountName: string;
  size?: number;
  testID?: string;
}) {
  const t = useTheme();
  const icon = iconFor(iconKey);
  return (
    <View
      testID={testID}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.32),
        backgroundColor: icon.color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <AppText style={{ color: '#FFFFFF', fontFamily: t.family.bold, fontSize: Math.round(size * 0.4) }} allowFontScaling={false}>
        {initialOf(issuer, accountName)}
      </AppText>
    </View>
  );
}

/**
 * Rotation of the two half rings over the elapsed fraction of the period.
 * A half ring with coloured top + right borders spans 315° → 135°; rotated
 * by +45° it covers exactly the right half (0° → 180°). Right clip: turns
 * 45° → 225° in the first half of the period (its arc slides out of view);
 * left clip: stays full (225°) and then turns 225° → 405°.
 */
export const RING_RIGHT_HALF = { inputRange: [0, 0.5, 1], outputRange: ['45deg', '225deg', '225deg'] };
export const RING_LEFT_HALF = { inputRange: [0, 0.5, 1], outputRange: ['225deg', '225deg', '405deg'] };

/**
 * Ring that empties clockwise from 12 o'clock as `phase` goes 0 → 1.
 * Built from two clipped half rings whose rotation is interpolated from
 * the shared phase value, so the whole animation runs on the native
 * driver (no SVG props per frame, no JS work per frame).
 */
export function ProgressRing({
  phase,
  size,
  stroke,
  color,
  track,
  testID,
}: {
  phase: Animated.Value;
  size: number;
  stroke: number;
  color: string;
  track: string;
  testID?: string;
}) {
  const half = size / 2;
  // Colored top+right borders = a half ring from 315° to 135°; +45° puts it
  // on the right half. Each clip shows only its own half.
  const rightRotate = phase.interpolate(RING_RIGHT_HALF);
  const leftRotate = phase.interpolate(RING_LEFT_HALF);
  const ring = {
    position: 'absolute' as const,
    top: 0,
    width: size,
    height: size,
    borderRadius: half,
    borderWidth: stroke,
    borderTopColor: color,
    borderRightColor: color,
    borderBottomColor: 'transparent',
    borderLeftColor: 'transparent',
  };
  return (
    <View
      testID={testID}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{ width: size, height: size }}
    >
      <View style={[StyleSheet.absoluteFill, { borderRadius: half, borderWidth: stroke, borderColor: track }]} />
      <View style={{ position: 'absolute', left: half, top: 0, width: half, height: size, overflow: 'hidden' }}>
        <Animated.View
          testID={testID ? `${testID}-right` : undefined}
          style={[ring, { left: -half, transform: [{ rotate: rightRotate }] }]}
        />
      </View>
      <View style={{ position: 'absolute', left: 0, top: 0, width: half, height: size, overflow: 'hidden' }}>
        <Animated.View
          testID={testID ? `${testID}-left` : undefined}
          style={[ring, { left: 0, transform: [{ rotate: leftRotate }] }]}
        />
      </View>
    </View>
  );
}

/**
 * Countdown: "22s" + smooth ring; red in the last 5 seconds. The number
 * comes from the shared second ticker (via `remaining`), the ring from the
 * shared per-period animated value.
 */
export function CountdownRing({
  remaining,
  period,
  size = 28,
  testID,
}: {
  remaining: number;
  period: number;
  size?: number;
  testID?: string;
}) {
  const t = useTheme();
  const phase = useRingPhase(period);
  const warning = remaining <= COUNTDOWN_WARNING_SECONDS;
  const color = warning ? t.colors.danger : t.colors.primary;
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={`${remaining} seconds left`}
      accessibilityValue={{ min: 0, max: period, now: remaining }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
        <AppText
          variant="small"
          testID={testID ? `${testID}-seconds` : undefined}
          style={{ color: warning ? t.colors.danger : t.colors.textMuted, fontFamily: t.family.semibold, fontVariant: ['tabular-nums'] }}
        >
          {remaining}
        </AppText>
        <AppText variant="small" style={{ color: warning ? t.colors.danger : t.colors.textMuted, fontFamily: t.family.semibold }}>
          s
        </AppText>
      </View>
      <ProgressRing
        phase={phase}
        size={size}
        stroke={3}
        color={color}
        track={t.colors.hairline}
        testID={testID ? `${testID}-ring` : undefined}
      />
    </View>
  );
}

/**
 * Short-lived confirmation ("Code copied"); announces itself to screen
 * readers (Stitch: elevated pill with a success outline + check icon).
 */
export function Toast({
  message,
  testID = 'toast',
  tone = 'success',
}: {
  message: string | null;
  testID?: string;
  tone?: 'success' | 'neutral';
}) {
  const t = useTheme();
  if (!message) return null;
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      pointerEvents="none"
      style={{
        position: 'absolute',
        bottom: t.spacing.xl,
        left: t.spacing.page,
        right: t.spacing.page,
        alignItems: 'center',
      }}
    >
      <View
        style={[
          styles.toast,
          {
            gap: t.spacing.sm,
            paddingVertical: 12,
            paddingHorizontal: t.spacing.md,
            borderRadius: t.radius.button,
            backgroundColor: t.colors.surfaceHigh,
            borderColor: tone === 'success' ? t.colors.success : t.colors.hairline,
          },
        ]}
      >
        {tone === 'success' ? <CheckCircle2 size={18} color={t.colors.success} strokeWidth={2} /> : null}
        <AppText variant="small" style={{ color: t.colors.text, fontFamily: t.family.medium, flexShrink: 1 }}>
          {message}
        </AppText>
      </View>
    </View>
  );
}

/** `[message, show]`: the message disappears after `ms`. */
export function useToast(ms = 2000): [string | null, (message: string) => void] {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const show = (next: string) => {
    if (timer.current) clearTimeout(timer.current);
    setMessage(next);
    timer.current = setTimeout(() => setMessage(null), ms);
  };
  return [message, show];
}

/** Picker for the built-in icon colours (confirm + edit screens). */
export function IconPicker({
  value,
  onChange,
  issuer,
  accountName,
  options,
}: {
  value: string;
  onChange: (key: string) => void;
  issuer: string;
  accountName: string;
  options: readonly { key: string; label: string }[];
}) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm }} accessibilityRole="radiogroup">
      {options.map((option) => {
        const selected = option.key === value;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="radio"
            accessibilityLabel={`${option.label} icon`}
            accessibilityState={{ selected, checked: selected }}
            onPress={() => onChange(option.key)}
            testID={`icon-${option.key}`}
            style={{
              minWidth: t.minTouch + 4,
              minHeight: t.minTouch + 4,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: t.radius.button + 2,
              borderWidth: 2,
              borderColor: selected ? t.colors.focus : 'transparent',
            }}
          >
            <AccountIcon iconKey={option.key} issuer={issuer} accountName={accountName} size={40} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    maxWidth: 440,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
});
