import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { RecoveryModule } from '../recovery/recovery.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import {
  ATTESTATION_VERIFIER,
  StubAttestationVerifier,
} from './attestation.js';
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
    { provide: ATTESTATION_VERIFIER, useClass: StubAttestationVerifier },
  ],
  exports: [DevicesService, RegistrationTicketService, DeviceSignatureGuard],
})
export class DevicesModule {}
