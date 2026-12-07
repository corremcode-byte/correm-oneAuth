import { Module } from '@nestjs/common';
import { RecoveryCodesService } from './recovery-codes.service.js';

@Module({
  providers: [RecoveryCodesService],
  exports: [RecoveryCodesService],
})
export class RecoveryModule {}
