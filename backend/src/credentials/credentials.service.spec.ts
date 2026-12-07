import { HttpStatus } from '@nestjs/common';
import { ApiError, ErrorCode } from '../common/errors.js';
import {
  DEFAULT_POLICIES,
  type SecurityPolicies,
} from '../policies/policy.schema.js';
import { CredentialsService } from './credentials.service.js';
import { PasswordHasher } from './password-hasher.service.js';

const PEPPER = Buffer.alloc(32, 7).toString('base64');

function realHasher(): PasswordHasher {
  const values: Record<string, unknown> = {
    PASSWORD_PEPPER: PEPPER,
    ARGON2_MEMORY_KIB: 19456,
    ARGON2_TIME_COST: 2,
    ARGON2_PARALLELISM: 1,
  };
  return new PasswordHasher({ get: (key: string) => values[key] } as never);
}

function setup(
  policies: SecurityPolicies = DEFAULT_POLICIES,
  hasher?: PasswordHasher,
) {
  const policiesService = { get: vi.fn().mockResolvedValue(policies) };
  const fakeHasher = {
    hash: vi.fn().mockResolvedValue('$argon2id$v=19$m=19456,t=2,p=1$fake$fake'),
  };
  const service = new CredentialsService(
    policiesService as never,
    (hasher ?? fakeHasher) as never,
  );
  return { service, policiesService, fakeHasher };
}

async function catchError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('expected an ApiError');
}

const GOOD = 'zebra-copper-lantern-mosaic';

describe('CredentialsService', () => {
  describe('assertAcceptable', () => {
    it('resolves for a password that meets the policy', async () => {
      const { service, policiesService } = setup();
      await expect(service.assertAcceptable(GOOD, {})).resolves.toBeUndefined();
      expect(policiesService.get).toHaveBeenCalledTimes(1);
    });

    it('throws 400 PASSWORD_POLICY_VIOLATION with the broken rules as details', async () => {
      const { service } = setup();
      const error = await catchError(service.assertAcceptable('short', {}));
      expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
      expect(error.code).toBe(ErrorCode.PASSWORD_POLICY_VIOLATION);
      expect(error.message).toBe(
        'The password does not meet the password policy.',
      );
      expect(error.details).toEqual([
        { rule: 'too_short', message: 'Use at least 12 characters.' },
      ]);
    });

    it('lists every broken rule', async () => {
      const { service } = setup();
      const error = await catchError(
        service.assertAcceptable('aaaaaaaaaaaa', {}),
      );
      const rules = (error.details as { rule: string }[]).map(
        (problem) => problem.rule,
      );
      expect(rules).toEqual(['common_password', 'repetitive_or_sequential']);
    });

    it('never includes the password in the error (message, details or response body)', async () => {
      const { service } = setup();
      const password = 'Password123!';
      const error = await catchError(service.assertAcceptable(password, {}));
      expect(error.message).not.toContain(password);
      expect(JSON.stringify(error.details)).not.toContain(password);
      expect(JSON.stringify(error.getResponse())).not.toContain(password);
    });

    it('passes the context (email / name) to the policy check', async () => {
      const { service } = setup();
      await expect(
        service.assertAcceptable('zorvathi2024!', {}),
      ).resolves.toBeUndefined();
      const error = await catchError(
        service.assertAcceptable('zorvathi2024!', {
          email: 'zorvathi@acme.com',
        }),
      );
      expect(error.details).toEqual([
        expect.objectContaining({ rule: 'contains_personal_info' }),
      ]);
    });

    it('uses the CURRENT policy from PoliciesService (e.g. a stricter minimum)', async () => {
      const strict: SecurityPolicies = {
        ...DEFAULT_POLICIES,
        passwordPolicy: { ...DEFAULT_POLICIES.passwordPolicy, minLength: 32 },
      };
      const { service } = setup(strict);
      const error = await catchError(service.assertAcceptable(GOOD, {}));
      expect(error.details).toEqual([
        { rule: 'too_short', message: 'Use at least 32 characters.' },
      ]);
    });

    it('respects blocklist: false from the policy', async () => {
      const noBlocklist: SecurityPolicies = {
        ...DEFAULT_POLICIES,
        passwordPolicy: {
          ...DEFAULT_POLICIES.passwordPolicy,
          blocklist: false,
        },
      };
      const { service } = setup(noBlocklist);
      await expect(
        service.assertAcceptable('password1234', {}),
      ).resolves.toBeUndefined();
    });

    it('propagates a failure to load the policy', async () => {
      const { service, policiesService } = setup();
      policiesService.get.mockRejectedValueOnce(new Error('db down'));
      await expect(service.assertAcceptable(GOOD, {})).rejects.toThrow(
        'db down',
      );
    });
  });

  describe('hashNewPassword', () => {
    it('validates, then returns the hash', async () => {
      const { service, fakeHasher } = setup();
      await expect(service.hashNewPassword(GOOD, {})).resolves.toBe(
        '$argon2id$v=19$m=19456,t=2,p=1$fake$fake',
      );
      expect(fakeHasher.hash).toHaveBeenCalledWith(GOOD);
    });

    it('does not hash a password that violates the policy', async () => {
      const { service, fakeHasher } = setup();
      await expect(
        service.hashNewPassword('password1234', {}),
      ).rejects.toMatchObject({
        code: ErrorCode.PASSWORD_POLICY_VIOLATION,
      });
      expect(fakeHasher.hash).not.toHaveBeenCalled();
    });

    it('produces a real argon2id hash that verifies (real hasher)', async () => {
      const hasher = realHasher();
      const { service } = setup(DEFAULT_POLICIES, hasher);
      const hash = await service.hashNewPassword(GOOD, {
        email: 'someone@example.com',
      });
      expect(hash.startsWith('$argon2id$')).toBe(true);
      expect(hash).not.toContain(GOOD);
      expect(await hasher.verify(hash, GOOD)).toBe(true);
    });

    it('exposes the hasher for login verification', () => {
      const hasher = realHasher();
      const { service } = setup(DEFAULT_POLICIES, hasher);
      expect(service.hasher).toBe(hasher);
    });
  });
});
