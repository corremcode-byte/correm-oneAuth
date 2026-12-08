import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppStatusStore } from '../stores/appStatusStore';
import { AppText } from './components';
import { useTheme } from './theme';

/** Shown on every screen while the phone is offline. */
export function OfflineBanner() {
  const online = useAppStatusStore((s) => s.online);
  const insets = useSafeAreaInsets();
  const t = useTheme();
  if (online) return null;
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="offline-banner"
      style={{
        position: 'absolute',
        top: insets.top,
        left: 0,
        right: 0,
        padding: t.spacing.sm,
        backgroundColor: t.colors.warningBg,
        alignItems: 'center',
      }}
    >
      <AppText style={{ color: t.colors.warning, fontWeight: '600' }}>
        You are offline. Codes still work; sign-in needs a connection.
      </AppText>
    </View>
  );
}
