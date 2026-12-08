import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ErrorCode, hasCode } from '../api/errors';
import type { ActionLinkKind } from '../features/links/deepLinks';
import { services } from '../services/app';
import { useAppStatusStore } from '../stores/appStatusStore';
import { AppText, Button, EmptyState, InfoBox, Screen, TextField } from '../ui/components';
import { SetPasswordForm } from './SetPasswordForm';

/**
 * Invite accept (/invite) and password reset (/reset-password). The token
 * comes from the email link fragment via appStatusStore.pendingLink (set by
 * app/+native-intent.tsx) and is kept in component memory only.
 */
export function ActionLinkScreen({ kind }: { kind: ActionLinkKind }) {
  const router = useRouter();
  const [token] = useState(() => {
    const link = useAppStatusStore.getState().pendingLink;
    return link && link.kind === kind ? link.token : null;
  });
  const [name, setName] = useState('');
  const [done, setDone] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(false);

  useEffect(() => {
    // Consume it: the token must not stay in global state.
    useAppStatusStore.getState().takePendingLink(kind);
  }, [kind]);

  const testID = kind === 'invite' ? 'invite-screen' : 'reset-screen';

  if (!token || linkInvalid) {
    return (
      <Screen testID={testID}>
        <EmptyState
          testID="link-invalid"
          title="This link does not work"
          message={
            linkInvalid
              ? 'The link is invalid, expired or already used. Ask for a new one.'
              : 'Open the link from your email on this phone again.'
          }
          action={
            kind === 'reset' ? (
              <Button label="Request a new link" onPress={() => router.replace('/forgot-password')} />
            ) : (
              <Button label="Back" onPress={() => router.replace('/')} />
            )
          }
        />
      </Screen>
    );
  }

  if (done) {
    return (
      <Screen testID={testID}>
        <AppText variant="heading">
          {kind === 'invite' ? 'Your account is ready' : 'Password changed'}
        </AppText>
        <InfoBox testID="link-done">
          <AppText>
            {kind === 'invite'
              ? 'Sign in with your email and the new password to register this phone.'
              : 'Sign in with your new password. Your other devices were signed out.'}
          </AppText>
        </InfoBox>
        <Button label="Sign in" onPress={() => router.replace('/sign-in')} testID="link-sign-in" />
      </Screen>
    );
  }

  const submit = async (password: string) => {
    try {
      if (kind === 'invite') {
        await services().api.acceptInvite(token, password, name.trim() || undefined);
      } else {
        await services().api.resetPassword(token, password);
      }
      setDone(true);
    } catch (error) {
      if (hasCode(error, ErrorCode.TOKEN_INVALID)) setLinkInvalid(true);
      throw error;
    }
  };

  return (
    <Screen testID={testID}>
      <AppText variant="heading">
        {kind === 'invite' ? 'Set up your account' : 'Choose a new password'}
      </AppText>
      <SetPasswordForm
        submitLabel={kind === 'invite' ? 'Create account' : 'Save new password'}
        onSubmit={submit}
        extraFields={
          kind === 'invite' ? (
            <TextField
              label="Your name (optional)"
              value={name}
              onChangeText={setName}
              autoCapitalize="words"
              maxLength={100}
              testID="invite-name"
            />
          ) : null
        }
      />
    </Screen>
  );
}

export function InviteScreen() {
  return <ActionLinkScreen kind="invite" />;
}

export function ResetPasswordScreen() {
  return <ActionLinkScreen kind="reset" />;
}
