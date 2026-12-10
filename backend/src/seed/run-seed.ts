import type { ConfigService } from '@nestjs/config';
import { AuditEvent } from '../audit/audit-events.js';
import { normalizeEmail } from '../common/email.js';
import type { Env } from '../config/env.schema.js';
import { PasswordHasher } from '../credentials/password-hasher.service.js';
import { checkPassword } from '../credentials/password-policy.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  DEFAULT_POLICIES,
  parseJsonPolicy,
  passwordPolicySchema,
} from '../policies/policy.schema.js';

export type SeedEnv = Pick<
  Env,
  | 'PASSWORD_PEPPER'
  | 'ARGON2_MEMORY_KIB'
  | 'ARGON2_TIME_COST'
  | 'ARGON2_PARALLELISM'
  | 'SEED_SUPERADMIN_EMAIL'
  | 'SEED_SUPERADMIN_PASSWORD'
> &
  Partial<Pick<Env, 'SEED_SUPERADMIN_SKIP_POLICY' | 'NODE_ENV'>>;

export type SeedPrisma = Pick<
  PrismaClient,
  'securityPolicy' | 'user' | 'auditLog'
>;

export interface SeedResult {
  policy: 'created' | 'exists';
  superadmin: 'created' | 'exists' | 'skipped';
}

export class SeedError extends Error {}

/** Minimal ConfigService stand-in so the seed hashes exactly like the API. */
function configFrom(env: SeedEnv): ConfigService<Env, true> {
  return { get: (key: keyof SeedEnv) => env[key] } as unknown as ConfigService<
    Env,
    true
  >;
}

/**
 * Idempotent seed (safe to run any number of times):
 * 1. the single security_policies row with the doc defaults (if none exists);
 * 2. one superadmin from SEED_SUPERADMIN_EMAIL / SEED_SUPERADMIN_PASSWORD
 *    (if set and the email does not exist yet). The password is checked
 *    against the password policy and is NEVER logged or printed.
 * Existing rows are never modified.
 */
export async function runSeed(
  prisma: SeedPrisma,
  env: SeedEnv,
  log: (line: string) => void,
): Promise<SeedResult> {
  const result: SeedResult = { policy: 'exists', superadmin: 'skipped' };

  let policyRow = await prisma.securityPolicy.findFirst({
    orderBy: { createdAt: 'asc' },
  });
  if (!policyRow) {
    policyRow = await prisma.securityPolicy.create({
      data: {
        selfSignup: DEFAULT_POLICIES.selfSignup,
        allowedEmailDomains: DEFAULT_POLICIES.allowedEmailDomains,
        maxDevices: DEFAULT_POLICIES.maxDevices,
        attestationMode: DEFAULT_POLICIES.attestationMode,
        passwordPolicy: DEFAULT_POLICIES.passwordPolicy,
        lockoutPolicy: DEFAULT_POLICIES.lockoutPolicy,
        sessionPolicy: DEFAULT_POLICIES.sessionPolicy,
        minAppVersion: DEFAULT_POLICIES.minAppVersion,
        recoveryPolicy: DEFAULT_POLICIES.recoveryPolicy,
      },
    });
    result.policy = 'created';
    log('Seed: security_policies row created with default values.');
  } else {
    log('Seed: security_policies row already exists (left unchanged).');
  }

  const rawEmail = env.SEED_SUPERADMIN_EMAIL;
  const password = env.SEED_SUPERADMIN_PASSWORD;
  if (!rawEmail || !password) {
    log(
      'Seed: SEED_SUPERADMIN_EMAIL / SEED_SUPERADMIN_PASSWORD not set - no superadmin created.',
    );
    return result;
  }
  const email = normalizeEmail(rawEmail);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    result.superadmin = 'exists';
    log(
      existing.role === 'superadmin'
        ? 'Seed: superadmin already exists (left unchanged; password NOT reset).'
        : 'Seed: a non-superadmin user with SEED_SUPERADMIN_EMAIL exists - left unchanged (no silent privilege escalation).',
    );
    return result;
  }

  const passwordPolicy = parseJsonPolicy(
    passwordPolicySchema,
    policyRow.passwordPolicy,
  ).value;
  const problems = checkPassword(password, passwordPolicy, { email });
  const skipPolicy =
    env.SEED_SUPERADMIN_SKIP_POLICY === true && env.NODE_ENV !== 'production';
  if (problems.length > 0 && skipPolicy) {
    // Explicit dev-only override (user decision). Rule names only, never the password.
    log(
      `Seed: WARNING - SEED_SUPERADMIN_SKIP_POLICY=true: superadmin password breaks the policy (${problems.map((p) => p.rule).join(', ')}). Dev only; change it before production.`,
    );
  } else if (problems.length > 0) {
    // Rule names only: never echo the password itself.
    throw new SeedError(
      `SEED_SUPERADMIN_PASSWORD does not meet the password policy (${problems.map((p) => p.rule).join(', ')}).`,
    );
  }

  const hasher = new PasswordHasher(configFrom(env));
  const now = new Date();
  const user = await prisma.user.create({
    data: {
      email,
      role: 'superadmin',
      status: 'active',
      emailVerifiedAt: now,
      passwordHash: await hasher.hash(password),
      passwordChangedAt: now,
    },
  });
  await prisma.auditLog.create({
    data: {
      eventType: AuditEvent.USER_REGISTERED,
      result: 'success',
      actorType: 'system',
      targetType: 'user',
      targetId: user.id,
      metadata: { source: 'seed', role: 'superadmin' },
    },
  });
  result.superadmin = 'created';
  log('Seed: superadmin created (credentials from backend/.env, not printed).');
  return result;
}
