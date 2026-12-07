import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import { CredentialsService } from './credentials.service.js';
import { PasswordHasher } from './password-hasher.service.js';

@Module({
  imports: [PoliciesModule],
  providers: [PasswordHasher, CredentialsService],
  exports: [PasswordHasher, CredentialsService],
})
export class CredentialsModule {}
