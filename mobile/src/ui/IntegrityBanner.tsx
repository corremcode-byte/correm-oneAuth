import { ShieldAlert } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { useIntegrityVerdict } from '../stores/integrityStore';
import { AppText, InfoBox, Screen } from './components';
import { StatusHero } from './kit';
import { useTheme } from './theme';

/**
 * Phase 7 monitor mode: this phone failed the server's integrity check
 * (Play Integrity / App Attest / key attestation). Everything keeps
 * working; the user is told and the admin sees it in the audit log.
 */
export function IntegrityBanner() {
  const verdict = useIntegrityVerdict();
  if (verdict !== 'warn') return null;
  return (
    <InfoBox tone="warning" testID="integrity-warning">
      <AppText>
        This phone did not pass the security check. It may be rooted or
        jailbroken, or the app may be modified. Your administrator can see
        this. Use an unmodified phone to keep your accounts safe.
      </AppText>
    </InfoBox>
  );
}

/**
 * Phase 7 enforce mode: sensitive features (sign-in approvals, backup,
 * recovery approvals) are blocked on a phone that failed the check. The
 * server refuses them as well; this screen explains why.
 */
export function IntegrityGate({ children, testID }: { children: ReactNode; testID: string }) {
  const t = useTheme();
  const verdict = useIntegrityVerdict();
  if (verdict !== 'block') return <>{children}</>;
  return (
    <Screen testID={testID}>
      <StatusHero
        testID="integrity-blocked"
        tone="danger"
        icon={<ShieldAlert size={40} color={t.colors.danger} strokeWidth={1.5} />}
        title="Blocked on this phone"
        message="This phone did not pass the security check, so your organisation blocks this feature here. Your codes still work. Use an unmodified phone with OneAuth from the official store, or contact your administrator."
      />
    </Screen>
  );
}
