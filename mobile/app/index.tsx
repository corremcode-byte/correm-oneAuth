import { Redirect } from 'expo-router';
import { useAppStatusStore } from '../src/stores/appStatusStore';
import { useAuthStore } from '../src/stores/authStore';

/** Entry: send the user to the right place for the current state. */
export default function Index() {
  const status = useAuthStore((s) => s.status);
  const sessionEnded = useAuthStore((s) => s.sessionEnded);
  const recoveryCodes = useAuthStore((s) => s.recoveryCodesToShow);
  const updateRequired = useAppStatusStore((s) => s.updateRequired);
  const pendingLink = useAppStatusStore((s) => s.pendingLink);

  if (updateRequired) return <Redirect href="/update-required" />;
  if (sessionEnded) return <Redirect href="/device-revoked" />;
  if (status === 'signedIn' && recoveryCodes) return <Redirect href="/recovery-codes" />;
  if (status === 'signedIn' || status === 'local') return <Redirect href="/accounts" />;
  if (pendingLink) {
    return <Redirect href={pendingLink.kind === 'invite' ? '/invite' : '/reset-password'} />;
  }
  return <Redirect href="/welcome" />;
}
