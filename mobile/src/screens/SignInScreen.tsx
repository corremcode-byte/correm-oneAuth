import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ErrorCode, hasCode } from '../api/errors';
import { userMessage } from '../features/errors/messages';
import {
  validateEmail,
  validatePasswordPresent,
} from '../features/forms/validation';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import { LogIn } from 'lucide-react-native';
import { Button, ErrorBanner, Screen, TextField } from '../ui/components';
import { ScreenHeader } from '../ui/kit';
import { useTheme } from '../ui/theme';

/** Seconds before "Resend code" is offered (server enforces its own cooldown). */
export const RESEND_COOLDOWN_SECONDS = 30;

export default function SignInScreen() {
  const router = useRouter();
  const t = useTheme();
  const startOtp = useAuthStore((s) => s.startOtp);
  const startApproval = useAuthStore((s) => s.startApproval);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string | null; password?: string | null }>({});
  const [banner, setBanner] = useState<string | null>(null);

  const submit = async () => {
    const next = {
      email: validateEmail(email),
      password: validatePasswordPresent(password),
    };
    setErrors(next);
    setBanner(null);
    if (next.email || next.password) return;

    try {
      const result = await services().api.login(email.trim(), password);
      const now = Date.now();
      if (result.status === 'approval_required') {
        // Phase 4: the account already has a phone; it must approve this one.
        startApproval({
          challengeId: result.challengeId,
          challengeToken: result.challengeToken,
          number: result.number,
          expiresAt: now + result.expiresIn * 1000,
        });
        setPassword('');
        router.push('/approval-required');
        return;
      }
      startOtp({
        email: email.trim(),
        otpId: result.otpId,
        purpose: 'sign_in',
        expiresAt: now + result.expiresIn * 1000,
        resendAvailableAt: now + RESEND_COOLDOWN_SECONDS * 1000,
      });
      setPassword('');
      router.push('/verify-otp');
    } catch (error) {
      if (
        hasCode(error, ErrorCode.APPROVAL_NOT_AVAILABLE) ||
        hasCode(error, ErrorCode.APPROVAL_REQUIRED)
      ) {
        setPassword('');
        router.push('/approval-required');
        return;
      }
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="sign-in-screen">
      <ScreenHeader
        icon={<LogIn size={28} color={t.colors.primary} strokeWidth={1.75} />}
        title="Sign in"
        subtitle="Sync encrypted backups and approve sign-ins from your devices."
      />
      <ErrorBanner message={banner} />
      <TextField
        label="Email"
        placeholder="you@domain.com"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        textContentType="username"
        autoComplete="email"
        error={errors.email}
        testID="sign-in-email"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        secret
        error={errors.password}
        testID="sign-in-password"
        onSubmitEditing={() => void submit()}
      />
      <Button label="Continue" onPress={submit} testID="sign-in-submit" />
      <Button
        label="Forgot password?"
        variant="link"
        onPress={() => router.push('/forgot-password')}
        testID="sign-in-forgot"
      />
      <Button
        label="Lost your phone? Use a recovery code"
        variant="link"
        onPress={() => router.push('/recovery')}
        testID="sign-in-recovery"
      />
    </Screen>
  );
}
