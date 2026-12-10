import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { RecoveryModule } from '../recovery/recovery.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import { PlatformAttestationVerifier } from '../attestation/platform-attestation.verifier.js';
import { ATTESTATION_VERIFIER } from './attestation.js';
import { AttestationGateGuard } from './attestation-gate.guard.js';
import { DeviceSignatureGuard } from './device-signature.guard.js';
import { DevicesController } from './devices.controller.js';
import { DevicesService } from './devices.service.js';
import { RegistrationTicketService } from './registration-ticket.service.js';

@Module({
  imports: [TokensModule, PoliciesModule, RecoveryModule, NotificationsModule],
  controllers: [DevicesController],
  providers: [
    DevicesService,
    RegistrationTicketService,
    DeviceSignatureGuard,
    // Final phase: enforce mode blocks sensitive actions of failed devices.
    AttestationGateGuard,
    // Phase 7: real Play Integrity / key attestation / App Attest checks
    // (StubAttestationVerifier stays available for tests).
    { provide: ATTESTATION_VERIFIER, useClass: PlatformAttestationVerifier },
  ],
  exports: [
    DevicesService,
    RegistrationTicketService,
    DeviceSignatureGuard,
    AttestationGateGuard,
  ],
})
export class DevicesModule {}
