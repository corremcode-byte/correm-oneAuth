import { Tabs } from 'expo-router';
import { useTheme } from '../../../src/ui/theme';

export default function TabsLayout() {
  const t = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.colors.primary,
        tabBarInactiveTintColor: t.colors.textMuted,
        tabBarStyle: { backgroundColor: t.colors.background, minHeight: 56 },
        tabBarAllowFontScaling: true,
      }}
    >
      <Tabs.Screen name="accounts" options={{ title: 'Accounts', tabBarAccessibilityLabel: 'Accounts' }} />
      <Tabs.Screen name="approvals" options={{ title: 'Approvals', tabBarAccessibilityLabel: 'Approvals' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarAccessibilityLabel: 'Settings' }} />
    </Tabs>
  );
}
