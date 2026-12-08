import { useRouter } from 'expo-router';
import { useState } from 'react';
import { userMessage } from '../features/errors/messages';
import {
  normaliseRecoveryCode,
  validateEmail,
  validatePasswordPresent,
  validateRecoveryCode,
} from '../features/forms/validation';
import { useSensitiveScreen } from '../security/screenProtection';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import {
  AppText,
  Button,
  ErrorBanner,
  InfoBox,
  Screen,
  TextField,
} from '../ui/components';
import { RESEND_COOLDOWN_SECONDS } from './SignInScreen';

/** Lost phone (doc 4.8): password + recovery code -> email OTP -> new device. */
export default function RecoveryScreen() {
  useSensitiveScreen('recovery-use');
  const router = useRouter();
  const startOtp = useAuthStore((s) => s.startOtp);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [banner, setBanner] = useState<string | null>(null);

  const submit = async () => {
    const next = {
      email: validateEmail(email),
      password: validatePasswordPresent(password),
      code: validateRecoveryCode(code),
    };
    setErrors(next);
    setBanner(null);
    if (next.email || next.password || next.code) return;
    try {
      const result = await services().api.useRecoveryCode(
        email.trim(),
        password,
        normaliseRecoveryCode(code),
      );
      const now = Date.now();
      startOtp({
        email: email.trim(),
        otpId: result.otpId,
        purpose: 'recovery',
        expiresAt: now + result.expiresIn * 1000,
        resendAvailableAt: now + RESEND_COOLDOWN_SECONDS * 1000,
      });
      setPassword('');
      setCode('');
      router.push('/verify-otp');
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="recovery-screen">
      <AppText variant="heading">Use a recovery code</AppText>
      <InfoBox>
        <AppText>
          Each recovery code works once. Your other phones will be signed out
          and this phone becomes your device.
        </AppText>
      </InfoBox>
      <ErrorBanner message={banner} />
      <TextField
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoComplete="email"
        error={errors.email}
        testID="recovery-email"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        secret
        error={errors.password}
        testID="recovery-password"
      />
      <TextField
        label="Recovery code"
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        error={errors.code}
        hint="Looks like ABCDE-12345"
        testID="recovery-code"
      />
      <Button label="Continue" onPress={submit} testID="recovery-submit" />
      <Button label="Back to sign in" variant="link" onPress={() => router.replace('/sign-in')} />
    </Screen>
  );
}
