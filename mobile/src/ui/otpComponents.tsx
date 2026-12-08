import { useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { iconFor, initialOf } from '../vault/icons';
import { AppText } from './components';
import { useTheme } from './theme';

/** Seconds at or below which the countdown turns red (A5). */
export const COUNTDOWN_WARNING_SECONDS = 5;

export function AccountIcon({
  iconKey,
  issuer,
  accountName,
  size = 40,
  testID,
}: {
  iconKey: string;
  issuer: string;
  accountName: string;
  size?: number;
  testID?: string;
}) {
  const icon = iconFor(iconKey);
  return (
    <View
      testID={testID}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: icon.color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <AppText style={{ color: '#FFFFFF', fontWeight: '700' }}>{initialOf(issuer, accountName)}</AppText>
    </View>
  );
}

/** Circular countdown; red in the last 5 seconds. */
export function CountdownRing({
  remaining,
  period,
  size = 32,
  testID,
}: {
  remaining: number;
  period: number;
  size?: number;
  testID?: string;
}) {
  const t = useTheme();
  const stroke = 4;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const warning = remaining <= COUNTDOWN_WARNING_SECONDS;
  const color = warning ? t.colors.danger : t.colors.primary;
  return (
    <View
      testID={testID}
      accessibilityLabel={`${remaining} seconds left`}
      accessibilityValue={{ min: 0, max: period, now: remaining }}
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
    >
      <Svg width={size} height={size} style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
        <Circle cx={size / 2} cy={size / 2} r={radius} stroke={t.colors.surfaceAlt} strokeWidth={stroke} fill="none" />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={color}
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={circumference * (1 - remaining / period)}
          strokeLinecap="round"
        />
      </Svg>
      <AppText
        variant="small"
        testID={testID ? `${testID}-seconds` : undefined}
        style={{ color: warning ? t.colors.danger : t.colors.text, fontWeight: '600' }}
      >
        {remaining}
      </AppText>
    </View>
  );
}

/** Short-lived confirmation ("Code copied"); announces itself to screen readers. */
export function Toast({ message, testID = 'toast' }: { message: string | null; testID?: string }) {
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
        bottom: t.spacing.lg,
        alignSelf: 'center',
        paddingVertical: t.spacing.sm,
        paddingHorizontal: t.spacing.md,
        borderRadius: t.radius.lg,
        backgroundColor: t.colors.text,
      }}
    >
      <AppText style={{ color: t.colors.background }}>{message}</AppText>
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
              minWidth: t.minTouch,
              minHeight: t.minTouch,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: t.radius.lg,
              borderWidth: 2,
              borderColor: selected ? t.colors.focus : 'transparent',
            }}
          >
            <AccountIcon iconKey={option.key} issuer={issuer} accountName={accountName} size={36} />
          </Pressable>
        );
      })}
    </View>
  );
}
