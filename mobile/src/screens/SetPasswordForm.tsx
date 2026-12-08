import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { ErrorCode, hasCode } from '../api/errors';
import { userMessage } from '../features/errors/messages';
import { validateNewPassword } from '../features/forms/validation';
import {
  hintsPass,
  passwordHints,
  policyViolationMessages,
} from '../features/password/strength';
import { AppText, Button, ErrorBanner, TextField } from '../ui/components';
import { useTheme } from '../ui/theme';

/**
 * Shared "choose a password" form (invite accept, reset, change): live hints
 * + the server's PASSWORD_POLICY_VIOLATION details.
 */
export function SetPasswordForm({
  submitLabel,
  onSubmit,
  email,
  extraFields,
  testID = 'set-password',
}: {
  submitLabel: string;
  onSubmit: (password: string) => Promise<void>;
  email?: string | null;
  extraFields?: ReactNode;
  testID?: string;
}) {
  const t = useTheme();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [policy, setPolicy] = useState<string[]>([]);
  const hints = passwordHints(password, { email });

  const submit = async () => {
    const problem = validateNewPassword(password, confirm);
    setFieldError(problem ?? (hintsPass(hints) ? null : 'The password does not meet all the hints.'));
    setBanner(null);
    setPolicy([]);
    if (problem || !hintsPass(hints)) return;
    try {
      await onSubmit(password);
    } catch (error) {
      if (hasCode(error, ErrorCode.PASSWORD_POLICY_VIOLATION)) {
        setPolicy(policyViolationMessages(error));
      }
      setBanner(userMessage(error));
    }
  };

  return (
    <View style={{ gap: t.spacing.md }}>
      <ErrorBanner message={banner} />
      {policy.length > 0 ? (
        <View testID={`${testID}-policy`} accessibilityRole="alert">
          {policy.map((m) => (
            <AppText key={m} variant="error">
              • {m}
            </AppText>
          ))}
        </View>
      ) : null}
      {extraFields}
      <TextField
        label="New password"
        value={password}
        onChangeText={setPassword}
        secret
        textContentType="newPassword"
        autoComplete="new-password"
        testID={`${testID}-password`}
      />
      <View testID={`${testID}-hints`}>
        {hints.map((h) => (
          <AppText
            key={h.id}
            variant="small"
            accessibilityLabel={`${h.ok ? 'Met' : 'Not met'}: ${h.label}`}
          >
            {h.ok ? '✓' : '○'} {h.label}
          </AppText>
        ))}
      </View>
      <TextField
        label="Repeat new password"
        value={confirm}
        onChangeText={setConfirm}
        secret
        error={fieldError}
        textContentType="newPassword"
        testID={`${testID}-confirm`}
      />
      <Button label={submitLabel} onPress={submit} testID={`${testID}-submit`} />
    </View>
  );
}
