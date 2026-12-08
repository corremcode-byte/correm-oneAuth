import { useRouter } from 'expo-router';
import { useState } from 'react';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import { AppText, Button, InfoBox, Screen, TextField } from '../ui/components';
import { SetPasswordForm } from './SetPasswordForm';

export default function ChangePasswordScreen() {
  const router = useRouter();
  const email = useAuthStore((s) => s.user?.email ?? null);
  const [current, setCurrent] = useState('');
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (done) {
    return (
      <Screen testID="change-password-screen">
        <AppText variant="heading">Password changed</AppText>
        <InfoBox testID="change-password-done">
          <AppText>Your other devices were signed out.</AppText>
        </InfoBox>
        <Button label="Done" onPress={() => router.back()} />
      </Screen>
    );
  }

  const submit = async (newPassword: string) => {
    if (current.length === 0) {
      setCurrentError('Enter your current password.');
      return;
    }
    setCurrentError(null);
    await services().api.changePassword(current, newPassword);
    setCurrent('');
    setDone(true);
  };

  return (
    <Screen testID="change-password-screen">
      <AppText variant="heading">Change password</AppText>
      <SetPasswordForm
        testID="change-password"
        submitLabel="Change password"
        email={email}
        onSubmit={submit}
        extraFields={
          <TextField
            label="Current password"
            value={current}
            onChangeText={setCurrent}
            secret
            error={currentError}
            testID="change-password-current"
          />
        }
      />
    </Screen>
  );
}
