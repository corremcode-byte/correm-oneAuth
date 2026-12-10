import { RecoveryRequestsScreen as Screen } from '../../src/screens/RecoveryPhase5Screens';
import { IntegrityGate } from '../../src/ui/IntegrityBanner';

/** Phase 7: blocked in attestation "enforce" mode when this phone failed the check. */
export default function Route() {
  return (
    <IntegrityGate testID="recovery-requests-screen">
      <Screen />
    </IntegrityGate>
  );
}
