import { Stack } from 'expo-router';
import { useTheme } from '../../src/ui/theme';

export default function AuthLayout() {
  const t = useTheme();
  return (
    <Stack
      screenOptions={{
        headerShown: true,
        headerTitle: '',
        headerBackButtonDisplayMode: 'minimal',
        headerStyle: { backgroundColor: t.colors.background },
        headerTintColor: t.colors.primary,
        contentStyle: { backgroundColor: t.colors.background },
      }}
    />
  );
}
