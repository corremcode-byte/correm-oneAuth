import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isWebPreview } from '../config/webPreview';
import { AppText } from './components';
import { useTheme } from './theme';

/** Permanent warning on the browser build (see src/config/webPreview.ts). */
export function WebPreviewBanner({ os }: { os?: string }) {
  const insets = useSafeAreaInsets();
  const t = useTheme();
  if (!isWebPreview(os)) return null;
  return (
    <View
      testID="web-preview-banner"
      accessibilityRole="alert"
      pointerEvents="none"
      style={{
        position: 'absolute',
        bottom: insets.bottom + 56,
        left: 0,
        right: 0,
        padding: t.spacing.xs,
        backgroundColor: t.colors.danger,
        alignItems: 'center',
      }}
    >
      <AppText style={{ color: t.colors.onDanger, fontWeight: '700' }}>
        WEB PREVIEW - not secure. Never add real accounts here.
      </AppText>
    </View>
  );
}
