import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  allowedDomainsSchema,
  DEFAULT_POLICIES,
  lockoutPolicySchema,
  minAppVersionSchema,
  parseJsonPolicy,
  passwordPolicySchema,
  type SecurityPolicies,
  sessionPolicySchema,
} from './policy.schema.js';

const CACHE_MS = 30_000;

/**
 * Reads the single platform-wide policy row (B8). Cached for 30 s so hot
 * paths (login, refresh) do not hit the database for every request.
 */
@Injectable()
export class PoliciesService {
  private readonly logger = new Logger(PoliciesService.name);
  private cache: { value: SecurityPolicies; expiresAt: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<SecurityPolicies> {
    const now = Date.now();
    if (this.cache && this.cache.expiresAt > now) return this.cache.value;

    const row = await this.prisma.securityPolicy.findFirst({
      orderBy: { createdAt: 'asc' },
    });
    let value: SecurityPolicies;
    if (!row) {
      this.logger.warn(
        'No security_policies row found: using built-in defaults (run npm run seed).',
      );
      value = DEFAULT_POLICIES;
    } else {
      const password = parseJsonPolicy(
        passwordPolicySchema,
        row.passwordPolicy,
      );
      const lockout = parseJsonPolicy(lockoutPolicySchema, row.lockoutPolicy);
      const session = parseJsonPolicy(sessionPolicySchema, row.sessionPolicy);
      const minApp = parseJsonPolicy(minAppVersionSchema, row.minAppVersion);
      const domains = parseJsonPolicy(
        allowedDomainsSchema,
        row.allowedEmailDomains,
      );
      for (const [name, part] of Object.entries({
        password,
        lockout,
        session,
        minApp,
        domains,
      })) {
        if (!part.valid)
          this.logger.warn(
            `security_policies.${name} is invalid: using defaults for it.`,
          );
      }
      value = {
        id: row.id,
        // A corrupt domain allow-list must not silently open sign-up to every
        // domain: self sign-up is switched off until the row is fixed.
        selfSignup: row.selfSignup && domains.valid,
        allowedEmailDomains: domains.value,
        maxDevices: Math.max(1, row.maxDevices),
        attestationMode: row.attestationMode,
        passwordPolicy: password.value,
        lockoutPolicy: lockout.value,
        sessionPolicy: session.value,
        minAppVersion: minApp.value,
      };
    }
    this.cache = { value, expiresAt: now + CACHE_MS };
    return value;
  }

  /** Drops the cache (after an admin edits the policy, and in tests). */
  invalidate(): void {
    this.cache = null;
  }
}
