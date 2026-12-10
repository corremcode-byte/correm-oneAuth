import { Tabs } from 'expo-router';
import { Bell, KeyRound, Settings } from 'lucide-react-native';
import { useApprovalsStore } from '../../../src/stores/approvalsStore';
import { useTheme } from '../../../src/ui/theme';

/**
 * Bottom tabs (Stitch "tabs-with-icon"): Codes / Approvals / Settings with
 * Lucide icons, a tonal active state and a pending-requests badge. The
 * Stitch glass blur is replaced by a solid surface (no blur dependency,
 * same contrast in both themes).
 */
export default function TabsLayout() {
  const t = useTheme();
  const pending = useApprovalsStore((s) => s.items.length);
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.colors.primary,
        tabBarInactiveTintColor: t.colors.textMuted,
        tabBarStyle: {
          backgroundColor: t.colors.tabBar,
          borderTopColor: t.colors.hairline,
          borderTopWidth: 1,
          minHeight: 64,
          paddingTop: 6,
        },
        tabBarLabelStyle: { fontFamily: t.family.semibold, fontSize: 12 },
        tabBarItemStyle: { minHeight: 52, borderRadius: t.radius.button, marginHorizontal: 4 },
        tabBarAllowFontScaling: true,
        sceneStyle: { backgroundColor: t.colors.background },
      }}
    >
      <Tabs.Screen
        name="accounts"
        options={{
          title: 'Codes',
          tabBarAccessibilityLabel: 'Codes',
          tabBarIcon: ({ color, size }) => <KeyRound color={color} size={size - 2} strokeWidth={1.9} />,
        }}
      />
      <Tabs.Screen
        name="approvals"
        options={{
          title: 'Approvals',
          tabBarAccessibilityLabel: pending > 0 ? `Approvals, ${pending} waiting` : 'Approvals',
          tabBarBadge: pending > 0 ? pending : undefined,
          tabBarBadgeStyle: { backgroundColor: t.colors.danger, color: t.colors.onDanger, fontSize: 11 },
          tabBarIcon: ({ color, size }) => <Bell color={color} size={size - 2} strokeWidth={1.9} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarAccessibilityLabel: 'Settings',
          tabBarIcon: ({ color, size }) => <Settings color={color} size={size - 2} strokeWidth={1.9} />,
        }}
      />
    </Tabs>
  );
}
