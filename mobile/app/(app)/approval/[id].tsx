import Screen from '../../../src/screens/ApprovalDetailScreen';
import { IntegrityGate } from '../../../src/ui/IntegrityBanner';

/** Phase 7: blocked in attestation "enforce" mode when this phone failed the check. */
export default function Route() {
  return (
    <IntegrityGate testID="approval-detail-screen">
      <Screen />
    </IntegrityGate>
  );
}
