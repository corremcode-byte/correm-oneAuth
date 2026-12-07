import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiError, ErrorCode } from '../common/errors.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PasswordHasher } from './password-hasher.service.js';
import { checkPassword, type PasswordContext } from './password-policy.js';

/** Password policy enforcement + hashing for the accounts module. */
@Injectable()
export class CredentialsService {
  constructor(
    private readonly policies: PoliciesService,
    readonly hasher: PasswordHasher,
  ) {}

  /** Throws PASSWORD_POLICY_VIOLATION (400) listing every broken rule. */
  async assertAcceptable(
    password: string,
    context: PasswordContext,
  ): Promise<void> {
    const { passwordPolicy } = await this.policies.get();
    const problems = checkPassword(password, passwordPolicy, context);
    if (problems.length > 0) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.PASSWORD_POLICY_VIOLATION,
        'The password does not meet the password policy.',
        problems,
      );
    }
  }

  /** Validates against the policy, then hashes. */
  async hashNewPassword(
    password: string,
    context: PasswordContext,
  ): Promise<string> {
    await this.assertAcceptable(password, context);
    return this.hasher.hash(password);
  }
}
