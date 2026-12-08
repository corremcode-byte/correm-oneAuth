import { useRouter } from 'expo-router';
import { useState } from 'react';
import { userMessage } from '../features/errors/messages';
import { validateEmail } from '../features/forms/validation';
import { services } from '../services/app';
import { AppText, Button, ErrorBanner, InfoBox, Screen, TextField } from '../ui/components';

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    const problem = validateEmail(email);
    setError(problem);
    setBanner(null);
    if (problem) return;
    try {
      await services().api.forgotPassword(email.trim());
      setSent(true);
    } catch (e) {
      setBanner(userMessage(e));
    }
  };

  if (sent) {
    return (
      <Screen testID="forgot-screen">
        <AppText variant="heading">Check your email</AppText>
        <InfoBox testID="forgot-sent">
          <AppText>
            If an account exists for that email, we sent a link to reset the
            password. Open it on this phone.
          </AppText>
        </InfoBox>
        <Button label="Back to sign in" onPress={() => router.replace('/sign-in')} />
      </Screen>
    );
  }

  return (
    <Screen testID="forgot-screen">
      <AppText variant="heading">Reset your password</AppText>
      <ErrorBanner message={banner} />
      <TextField
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoComplete="email"
        error={error}
        testID="forgot-email"
      />
      <Button label="Send reset link" onPress={submit} testID="forgot-submit" />
    </Screen>
  );
}
