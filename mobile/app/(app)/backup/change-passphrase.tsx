import { BackupChangePassphraseScreen as Screen } from '../../../src/screens/BackupScreens';
import { IntegrityGate } from '../../../src/ui/IntegrityBanner';

/** Phase 7: blocked in attestation "enforce" mode when this phone failed the check. */
export default function Route() {
  return (
    <IntegrityGate testID="backup-passphrase-screen">
      <Screen />
    </IntegrityGate>
  );
}
