import Screen from '../../../src/screens/ApprovalsScreen';
import { IntegrityGate } from '../../../src/ui/IntegrityBanner';

/** Phase 7: blocked in attestation "enforce" mode when this phone failed the check. */
export default function Route() {
  return (
    <IntegrityGate testID="approvals-screen">
      <Screen />
    </IntegrityGate>
  );
}
