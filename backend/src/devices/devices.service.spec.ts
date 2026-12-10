import { generateKeyPairSync, sign } from 'node:crypto';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuditService } from '../audit/audit.service.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { PoliciesService } from '../policies/policies.service.js';
import {
  DEFAULT_POLICIES,
  type SecurityPolicies,
} from '../policies/policy.schema.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { RecoveryCodesService } from '../recovery/recovery-codes.service.js';
import type { AccessTokenService } from '../tokens/access-token.service.js';
import {
  APP_SCOPE,
  type RefreshTokenService,
} from '../tokens/refresh-token.service.js';
import type { AttestationOutcome } from './attestation.js';
import type { RegisterDeviceInput } from './devices.schemas.js';
import { DevicesService, toDeviceView } from './devices.service.js';
import { registrationMessage } from './public-key.js';
import type {
  RegistrationTicket,
  RegistrationTicketService,
} from './registration-ticket.service.js';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const USER_ID = '0193a1b2-0000-7000-8000-000000000001';
const NEW_DEVICE_ID = '0193a1b2-0000-7000-8000-0000000000aa';
const TICKET = 'T'.repeat(43);
const NONCE = 'server_nonce_0123456789abcdefghijklmnopqrstu';
const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'req-1',
  userAgent: 'ua',
};

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const SPKI = keys.publicKey
  .export({ format: 'der', type: 'spki' })
  .toString('base64');

function signNonce(nonce: string, privateKey = keys.privateKey): string {
  return sign('sha256', registrationMessage(nonce), {
    key: privateKey,
    dsaEncoding: 'der',
  }).toString('base64');
}

function baseInput(
  over: Partial<RegisterDeviceInput> = {},
): RegisterDeviceInput {
  return {
    registrationTicket: TICKET,
    publicKey: SPKI,
    signature: signNonce(NONCE),
    platform: 'android',
    keyHardwareLevel: 'strongbox',
    model: 'Pixel 9',
    osVersion: '15',
    appVersion: '1.2.0',
    pushProvider: 'fcm',
    pushToken: 'fcm-push-token-123',
    ...over,
  };
}

interface Opts {
  ticket?: RegistrationTicket | null;
  consume?: boolean;
  policy?: Partial<SecurityPolicies>;
  attestation?: AttestationOutcome;
  activeCount?: number;
  others?: { id: string }[];
  user?: { id: string; email: string; status: string } | null;
  unusedCodes?: number;
}

function setup(opts: Opts = {}) {
  const ticket =
    opts.ticket === undefined
      ? { userId: USER_ID, nonce: NONCE, purpose: 'first_device' as const }
      : opts.ticket;
  const tickets = {
    peek: vi.fn().mockResolvedValue(ticket),
    consume: vi.fn().mockResolvedValue(opts.consume ?? true),
  };
  const policy: SecurityPolicies = {
    ...DEFAULT_POLICIES,
    minAppVersion: { android: '1.0.0', ios: '1.0.0' },
    ...opts.policy,
  };
  const policies = { get: vi.fn().mockResolvedValue(policy) };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    user: {
      findUnique: vi
        .fn()
        .mockResolvedValue(
          opts.user === undefined
            ? { id: USER_ID, email: 'alice@example.com', status: 'active' }
            : opts.user,
        ),
      update: vi.fn().mockResolvedValue({}),
    },
    device: {
      findFirst: vi.fn().mockResolvedValue({ id: NEW_DEVICE_ID }),
      count: vi.fn().mockResolvedValue(opts.activeCount ?? 0),
      findMany: vi.fn().mockResolvedValue(opts.others ?? []),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id: NEW_DEVICE_ID,
          status: 'active',
          revokedAt: null,
          revokeReason: null,
          createdAt: NOW,
          updatedAt: NOW,
          ...data,
        }),
      ),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
    device: { findMany: vi.fn(), findFirst: vi.fn() },
  };
  const refreshTokens = {
    issueForNewSession: vi.fn().mockResolvedValue({
      refreshToken: 'refresh-raw',
      expiresAt: new Date('2027-01-06T10:00:00.000Z'),
    }),
    revokeForDevice: vi.fn().mockResolvedValue(1),
  };
  const accessTokens = {
    sign: vi.fn().mockResolvedValue({ token: 'access-jwt', expiresIn: 900 }),
  };
  const recoveryCodes = {
    countUnused: vi.fn().mockResolvedValue(opts.unusedCodes ?? 0),
    generate: vi.fn().mockResolvedValue(['code-1', 'code-2']),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
  };
  const attestation = {
    verify: vi.fn().mockResolvedValue(opts.attestation ?? 'not_checked'),
  };

  const service = new DevicesService(
    prisma as unknown as PrismaService,
    tickets as unknown as RegistrationTicketService,
    policies as unknown as PoliciesService,
    refreshTokens as unknown as RefreshTokenService,
    accessTokens as unknown as AccessTokenService,
    recoveryCodes as unknown as RecoveryCodesService,
    audit as unknown as AuditService,
    notifications as unknown as NotificationsService,
    attestation,
  );
  return {
    service,
    tickets,
    policies,
    tx,
    prisma,
    refreshTokens,
    accessTokens,
    recoveryCodes,
    audit,
    notifications,
    attestation,
  };
}

async function expectApiError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<ApiError> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).getStatus()).toBe(status);
  expect((error as ApiError).code).toBe(code);
  return error as ApiError;
}

function expectFailureAudit(s: ReturnType<typeof setup>, reason: string): void {
  expect(s.audit.record).toHaveBeenCalledWith(
    expect.objectContaining({
      eventType: AuditEvent.DEVICE_REGISTRATION_FAILED,
      result: 'failure',
      metadata: { reason, platform: 'android' },
    }),
  );
}

describe('DevicesService.register', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('happy path (first device)', () => {
    it('creates the device, tokens and one-time recovery codes', async () => {
      const s = setup();
      const result = await s.service.register(baseInput(), ctx);

      expect(result.device).toMatchObject({
        id: NEW_DEVICE_ID,
        platform: 'android',
        model: 'Pixel 9',
        displayName: 'Pixel 9',
        keyHardwareLevel: 'strongbox',
        attestationStatus: 'not_checked',
        status: 'active',
        createdAt: NOW.toISOString(),
        revokedAt: null,
      });
      expect(result.device).not.toHaveProperty('publicKey');
      expect(result.device).not.toHaveProperty('pushToken');
      expect(result.tokens).toEqual({
        tokenType: 'Bearer',
        accessToken: 'access-jwt',
        expiresIn: 900,
        refreshToken: 'refresh-raw',
        refreshTokenExpiresAt: '2027-01-06T10:00:00.000Z',
      });
      expect(result.recoveryCodes).toEqual(['code-1', 'code-2']);
    });

    it('persists the canonical SPKI and device fields inside one transaction that locks the user row', async () => {
      const s = setup();
      await s.service.register(baseInput(), ctx);
      expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(s.tx.$queryRaw).toHaveBeenCalledTimes(1);
      const sql = (s.tx.$queryRaw.mock.calls[0]?.[0] as string[]).join('?');
      expect(sql).toContain('FOR UPDATE');
      expect(s.tx.device.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: USER_ID,
          publicKey: SPKI,
          pushProvider: 'fcm',
          pushToken: 'fcm-push-token-123',
          attestationStatus: 'not_checked',
          attestedAt: null,
          lastSeenAt: NOW,
        }),
      });
      expect(s.refreshTokens.issueForNewSession).toHaveBeenCalledWith(s.tx, {
        userId: USER_ID,
        deviceId: NEW_DEVICE_ID,
      });
      expect(s.recoveryCodes.generate).toHaveBeenCalledWith(USER_ID, s.tx);
      expect(s.tx.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { lastLoginAt: NOW },
      });
      expect(s.accessTokens.sign).toHaveBeenCalledWith({
        userId: USER_ID,
        deviceId: NEW_DEVICE_ID,
        scope: APP_SCOPE,
      });
    });

    it('consumes the ticket exactly once, after the checks', async () => {
      const s = setup();
      await s.service.register(baseInput(), ctx);
      expect(s.tickets.consume).toHaveBeenCalledTimes(1);
      expect(s.tickets.consume).toHaveBeenCalledWith(TICKET);
    });

    it('audits device.registered and recovery.codes_generated without secrets', async () => {
      const s = setup();
      await s.service.register(baseInput(), ctx);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.DEVICE_REGISTERED,
          result: 'success',
          actorId: USER_ID,
          targetId: NEW_DEVICE_ID,
          deviceId: NEW_DEVICE_ID,
          ctx,
          metadata: {
            platform: 'android',
            keyHardwareLevel: 'strongbox',
            attestationStatus: 'not_checked',
            purpose: 'first_device',
            revokedOtherDevices: 0,
            recoveryCodesIssued: true,
          },
        }),
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_CODES_GENERATED,
          metadata: { count: 2, trigger: 'device_registration' },
        }),
      );
      const serialized = JSON.stringify(s.audit.record.mock.calls);
      for (const secret of [
        TICKET,
        NONCE,
        'code-1',
        'refresh-raw',
        'access-jwt',
        'fcm-push-token-123',
      ]) {
        expect(serialized).not.toContain(secret);
      }
    });

    it("sends the 'new_device' email to the account owner", async () => {
      const s = setup();
      await s.service.register(baseInput(), ctx);
      expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'alice@example.com',
        'new_device',
        {
          deviceName: 'Pixel 9',
          platform: 'android',
          at: NOW.toISOString(),
        },
      );
    });

    it('uses displayName when given, falls back to model, then to "Unnamed device" in the email', async () => {
      const named = setup();
      const r1 = await named.service.register(
        baseInput({ displayName: 'Work phone' }),
        ctx,
      );
      expect(r1.device.displayName).toBe('Work phone');

      const anonymous = setup();
      const r2 = await anonymous.service.register(
        baseInput({ model: undefined, displayName: undefined }),
        ctx,
      );
      expect(r2.device.displayName).toBeNull();
      expect(anonymous.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'alice@example.com',
        'new_device',
        expect.objectContaining({ deviceName: 'Unnamed device' }),
      );
    });

    it('does not return recovery codes when the user still has unused codes', async () => {
      const s = setup({ unusedCodes: 5 });
      const result = await s.service.register(baseInput(), ctx);
      expect(result).not.toHaveProperty('recoveryCodes');
      expect(s.recoveryCodes.generate).not.toHaveBeenCalled();
      expect(s.audit.record).not.toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_CODES_GENERATED,
        }),
      );
    });

    it('moves a push token away from any old row before creating the device', async () => {
      const s = setup();
      await s.service.register(baseInput(), ctx);
      expect(s.tx.device.updateMany).toHaveBeenCalledWith({
        where: { pushToken: 'fcm-push-token-123' },
        data: { pushToken: null, pushProvider: null },
      });
      const moveOrder = s.tx.device.updateMany.mock.invocationCallOrder[0] ?? 0;
      const createOrder = s.tx.device.create.mock.invocationCallOrder[0] ?? 0;
      expect(moveOrder).toBeLessThan(createOrder);
    });

    it('does not touch other rows when no push token is sent', async () => {
      const s = setup();
      await s.service.register(
        baseInput({ pushToken: undefined, pushProvider: undefined }),
        ctx,
      );
      expect(s.tx.device.updateMany).not.toHaveBeenCalled();
      expect(s.tx.device.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ pushToken: null, pushProvider: null }),
      });
    });

    it('accepts a JWK public key and stores it as SPKI', async () => {
      const s = setup();
      const jwk = keys.publicKey.export({ format: 'jwk' }) as {
        x: string;
        y: string;
      };
      await s.service.register(
        baseInput({
          publicKey: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
        }),
        ctx,
      );
      expect(s.tx.device.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ publicKey: SPKI }),
      });
    });
  });

  describe('ticket', () => {
    it('rejects an invalid / expired ticket with 400 REGISTRATION_TICKET_INVALID and audits anonymously', async () => {
      const s = setup({ ticket: null });
      await expectApiError(
        s.service.register(baseInput(), ctx),
        400,
        ErrorCode.REGISTRATION_TICKET_INVALID,
      );
      expectFailureAudit(s, 'ticket_invalid');
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ actorType: 'anonymous', actorId: null }),
      );
      expect(s.tickets.consume).not.toHaveBeenCalled();
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects when the ticket was consumed concurrently (race) and creates nothing', async () => {
      const s = setup({ consume: false });
      await expectApiError(
        s.service.register(baseInput(), ctx),
        400,
        ErrorCode.REGISTRATION_TICKET_INVALID,
      );
      expectFailureAudit(s, 'ticket_already_used');
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('a duplicate submit with the same ticket fails the second time', async () => {
      const s = setup();
      let consumed = false;
      s.tickets.peek.mockImplementation(() =>
        Promise.resolve(
          consumed
            ? null
            : { userId: USER_ID, nonce: NONCE, purpose: 'first_device' },
        ),
      );
      s.tickets.consume.mockImplementation(() => {
        const first = !consumed;
        consumed = true;
        return Promise.resolve(first);
      });
      await s.service.register(baseInput(), ctx);
      await expectApiError(
        s.service.register(baseInput(), ctx),
        400,
        ErrorCode.REGISTRATION_TICKET_INVALID,
      );
      expect(s.tx.device.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('key and signature', () => {
    it('rejects a non-P-256 public key with 400 INVALID_PUBLIC_KEY, ticket not consumed', async () => {
      const s = setup();
      const ed25519Spki = generateKeyPairSync('ed25519')
        .publicKey.export({ format: 'der', type: 'spki' })
        .toString('base64');
      await expectApiError(
        s.service.register(baseInput({ publicKey: ed25519Spki }), ctx),
        400,
        ErrorCode.INVALID_PUBLIC_KEY,
      );
      expectFailureAudit(s, 'invalid_public_key');
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ actorType: 'user', actorId: USER_ID }),
      );
      expect(s.tickets.consume).not.toHaveBeenCalled();
    });

    it('rejects a signature from another key with 401 DEVICE_SIGNATURE_INVALID, ticket not consumed', async () => {
      const s = setup();
      const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      await expectApiError(
        s.service.register(
          baseInput({ signature: signNonce(NONCE, other.privateKey) }),
          ctx,
        ),
        401,
        ErrorCode.DEVICE_SIGNATURE_INVALID,
      );
      expectFailureAudit(s, 'bad_signature');
      expect(s.tickets.consume).not.toHaveBeenCalled();
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a signature over a different nonce, ticket not consumed', async () => {
      const s = setup();
      await expectApiError(
        s.service.register(
          baseInput({ signature: signNonce('some-other-nonce') }),
          ctx,
        ),
        401,
        ErrorCode.DEVICE_SIGNATURE_INVALID,
      );
      expect(s.tickets.consume).not.toHaveBeenCalled();
    });
  });

  describe('app version policy', () => {
    it('rejects a version below the platform minimum with 426 APP_UPDATE_REQUIRED + minVersion', async () => {
      const s = setup({
        policy: { minAppVersion: { android: '2.0.0', ios: '1.0.0' } },
      });
      const error = await expectApiError(
        s.service.register(baseInput({ appVersion: '1.9.9' }), ctx),
        426,
        ErrorCode.APP_UPDATE_REQUIRED,
      );
      expect(error.details).toEqual({ minVersion: '2.0.0' });
      expectFailureAudit(s, 'app_version_too_old');
      expect(s.tickets.consume).not.toHaveBeenCalled();
    });

    it('treats a missing appVersion as 0.0.0', async () => {
      const s = setup();
      await expectApiError(
        s.service.register(baseInput({ appVersion: undefined }), ctx),
        426,
        ErrorCode.APP_UPDATE_REQUIRED,
      );
    });

    it('accepts exactly the minimum version and uses the per-platform minimum', async () => {
      const s = setup({
        policy: { minAppVersion: { android: '9.0.0', ios: '1.2.0' } },
      });
      await expect(
        s.service.register(
          baseInput({ platform: 'ios', appVersion: '1.2.0' }),
          ctx,
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('attestation policy', () => {
    it('enforce + unverified -> 403 ATTESTATION_FAILED, ticket not consumed', async () => {
      const s = setup({
        policy: { attestationMode: 'enforce' },
        attestation: 'unverified',
      });
      await expectApiError(
        s.service.register(baseInput({ attestation: 'token' }), ctx),
        403,
        ErrorCode.ATTESTATION_FAILED,
      );
      expectFailureAudit(s, 'attestation_failed');
      expect(s.tickets.consume).not.toHaveBeenCalled();
      // Phase 7 adds keyHardwareLevel + publicKeySpki to the verifier input.
      expect(s.attestation.verify).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: 'android',
          attestation: 'token',
          nonce: NONCE,
          mode: 'enforce',
        }),
      );
    });

    it('enforce + passed but a software key -> 403 ATTESTATION_FAILED', async () => {
      const s = setup({
        policy: { attestationMode: 'enforce' },
        attestation: 'passed',
      });
      await expectApiError(
        s.service.register(baseInput({ keyHardwareLevel: 'software' }), ctx),
        403,
        ErrorCode.ATTESTATION_FAILED,
      );
    });

    it('enforce + passed + hardware key -> registered with attestationStatus passed and attestedAt', async () => {
      const s = setup({
        policy: { attestationMode: 'enforce' },
        attestation: 'passed',
      });
      const result = await s.service.register(baseInput(), ctx);
      expect(result.device.attestationStatus).toBe('passed');
      expect(s.tx.device.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          attestationStatus: 'passed',
          attestedAt: NOW,
        }),
      });
    });

    it('monitor + unverified -> allowed and stored as unverified', async () => {
      const s = setup({
        policy: { attestationMode: 'monitor' },
        attestation: 'unverified',
      });
      const result = await s.service.register(
        baseInput({ keyHardwareLevel: 'software' }),
        ctx,
      );
      expect(result.device.attestationStatus).toBe('unverified');
    });

    it('Phase 7: uses verifyDetailed, forwards the evidence and audits the verdict', async () => {
      const s = setup({ policy: { attestationMode: 'monitor' } });
      const verifyDetailed = vi.fn().mockResolvedValue({
        outcome: 'failed',
        reasons: ['key_attestation:challenge_mismatch'],
        checks: { keyAttestation: { status: 'failed' } },
      });
      Object.assign(s.attestation, { verifyDetailed });
      const result = await s.service.register(
        baseInput({ attestation: 'pi-token', keyAttestationChain: ['Y2VydA=='] }),
        ctx,
      );
      // monitor never blocks
      expect(result.device.attestationStatus).toBe('failed');
      expect(s.attestation.verify).not.toHaveBeenCalled();
      expect(verifyDetailed).toHaveBeenCalledWith(
        expect.objectContaining({
          attestation: 'pi-token',
          keyAttestationChain: ['Y2VydA=='],
          keyHardwareLevel: 'strongbox',
          publicKeySpki: expect.any(String),
        }),
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.DEVICE_ATTESTATION_CHECKED,
          result: 'failure',
          metadata: expect.objectContaining({
            mode: 'monitor',
            outcome: 'failed',
            reasons: ['key_attestation:challenge_mismatch'],
          }),
        }),
      );
    });

    it('Phase 7: stores the App Attest key (counter 0) only when attestation passed', async () => {
      const s = setup({ policy: { attestationMode: 'enforce' } });
      Object.assign(s.attestation, {
        verifyDetailed: vi.fn().mockResolvedValue({
          outcome: 'passed',
          reasons: [],
          checks: {},
          appAttestPublicKey: 'cHVibGljLWtleQ==',
        }),
      });
      await s.service.register(
        baseInput({ platform: 'ios', keyHardwareLevel: 'secure_enclave' }),
        ctx,
      );
      expect(s.tx.device.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          appAttestPublicKey: 'cHVibGljLWtleQ==',
          appAttestCounter: 0,
        }),
      });
    });

    it('Phase 7: off mode does not audit an attestation verdict', async () => {
      const s = setup({ policy: { attestationMode: 'off' } });
      await s.service.register(baseInput(), ctx);
      expect(s.audit.record).not.toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.DEVICE_ATTESTATION_CHECKED,
        }),
      );
    });

    it('Phase 7: reports the registration to the risk rules', async () => {
      const s = setup();
      const risk = { recordDeviceRegistered: vi.fn() };
      const service = new DevicesService(
        s.prisma as never,
        s.tickets as never,
        s.policies as never,
        s.refreshTokens as never,
        s.accessTokens as never,
        s.recoveryCodes as never,
        s.audit as never,
        s.notifications as never,
        s.attestation,
        risk as never,
      );
      const result = await service.register(baseInput(), ctx);
      expect(risk.recordDeviceRegistered).toHaveBeenCalledWith(
        USER_ID,
        result.device.id,
        ctx,
      );
    });

    it('off -> stored as not_checked whatever the verifier says', async () => {
      const s = setup({
        policy: { attestationMode: 'off' },
        attestation: 'failed',
      });
      const result = await s.service.register(baseInput(), ctx);
      expect(result.device.attestationStatus).toBe('not_checked');
    });
  });

  describe('device limits and purposes', () => {
    it('first_device purpose but the user already has an active device -> 409 APPROVAL_REQUIRED', async () => {
      const s = setup({ activeCount: 1 });
      const error = await expectApiError(
        s.service.register(baseInput(), ctx),
        409,
        ErrorCode.APPROVAL_REQUIRED,
      );
      expect(error.details).toEqual({
        nextStep: 'approval_required',
        fallback: 'POST /auth/recovery/use',
      });
      expectFailureAudit(s, 'approval_required');
      expect(s.tx.device.create).not.toHaveBeenCalled();
      expect(s.accessTokens.sign).not.toHaveBeenCalled();
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
    });

    it('max_devices reached -> 409 MAX_DEVICES_REACHED with maxDevices', async () => {
      // first_device: only reachable when maxDevices <= activeCount = 0
      // (first_device with a device -> approval_required; recovery skips the limit).
      const s = setup({ policy: { maxDevices: 0 }, activeCount: 0 });
      const error = await expectApiError(
        s.service.register(baseInput(), ctx),
        409,
        ErrorCode.MAX_DEVICES_REACHED,
      );
      expect(error.details).toEqual({ maxDevices: 0 });
      expectFailureAudit(s, 'max_devices_reached');
      expect(s.tx.device.create).not.toHaveBeenCalled();
    });

    it('approved_device purpose (Phase 4): registers next to the existing device, nothing revoked', async () => {
      const s = setup({
        ticket: { userId: USER_ID, nonce: NONCE, purpose: 'approved_device' },
        policy: { maxDevices: 3 },
        activeCount: 1,
      });
      await expect(s.service.register(baseInput(), ctx)).resolves.toBeDefined();
      expect(s.tx.device.create).toHaveBeenCalledTimes(1);
      expect(s.refreshTokens.revokeForDevice).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.DEVICE_REGISTERED,
          metadata: expect.objectContaining({ purpose: 'approved_device' }),
        }),
      );
    });

    it('approved_device purpose at max_devices -> 409 MAX_DEVICES_REACHED (limit enforced at registration)', async () => {
      const s = setup({
        ticket: { userId: USER_ID, nonce: NONCE, purpose: 'approved_device' },
        policy: { maxDevices: 2 },
        activeCount: 2,
      });
      const error = await expectApiError(
        s.service.register(baseInput(), ctx),
        409,
        ErrorCode.MAX_DEVICES_REACHED,
      );
      expect(error.details).toEqual({ maxDevices: 2 });
      expect(s.tx.device.create).not.toHaveBeenCalled();
    });

    it('recovery purpose revokes all other active devices and their refresh tokens', async () => {
      const others = [{ id: 'old-1' }, { id: 'old-2' }];
      const s = setup({
        ticket: { userId: USER_ID, nonce: NONCE, purpose: 'recovery' },
        activeCount: 2,
        others,
      });
      await s.service.register(baseInput(), ctx);
      for (const { id } of others) {
        expect(s.tx.device.update).toHaveBeenCalledWith({
          where: { id },
          data: {
            status: 'revoked',
            revokedAt: NOW,
            revokeReason: 'recovered_on_new_device',
            pushToken: null,
            pushProvider: null,
          },
        });
        expect(s.refreshTokens.revokeForDevice).toHaveBeenCalledWith(
          id,
          'device_revoked',
          s.tx,
        );
      }
      expect(s.tx.device.create).toHaveBeenCalledTimes(1);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.DEVICE_REGISTERED,
          metadata: expect.objectContaining({
            purpose: 'recovery',
            revokedOtherDevices: 2,
          }),
        }),
      );
    });

    it('recovery purpose is not blocked by max_devices (old devices are revoked first)', async () => {
      const s = setup({
        ticket: { userId: USER_ID, nonce: NONCE, purpose: 'recovery' },
        policy: { maxDevices: 1 },
        activeCount: 3,
        others: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      });
      await expect(s.service.register(baseInput(), ctx)).resolves.toBeDefined();
    });

    it('a user who is no longer active gets 400 REGISTRATION_TICKET_INVALID (generic)', async () => {
      const s = setup({
        user: { id: USER_ID, email: 'a@b.c', status: 'suspended' },
      });
      await expectApiError(
        s.service.register(baseInput(), ctx),
        400,
        ErrorCode.REGISTRATION_TICKET_INVALID,
      );
      expectFailureAudit(s, 'user_not_active');
      expect(s.tx.device.create).not.toHaveBeenCalled();
    });

    it('a deleted user gets 400 REGISTRATION_TICKET_INVALID', async () => {
      const s = setup({ user: null });
      await expectApiError(
        s.service.register(baseInput(), ctx),
        400,
        ErrorCode.REGISTRATION_TICKET_INVALID,
      );
    });
  });

  describe('failure propagation', () => {
    it('a DB failure inside the transaction propagates and sends no email', async () => {
      const s = setup();
      s.tx.device.create.mockRejectedValueOnce(new Error('db down'));
      await expect(s.service.register(baseInput(), ctx)).rejects.toThrow(
        'db down',
      );
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
      expect(s.accessTokens.sign).not.toHaveBeenCalled();
    });

    it('a Redis failure on peek propagates (503 from the ticket service)', async () => {
      const s = setup();
      s.tickets.peek.mockRejectedValueOnce(ApiError.serviceUnavailable());
      await expectApiError(
        s.service.register(baseInput(), ctx),
        503,
        ErrorCode.SERVICE_UNAVAILABLE,
      );
    });
  });
});

describe('DevicesService.list / revoke', () => {
  const device = {
    id: 'dev-1',
    userId: USER_ID,
    platform: 'ios',
    model: 'iPhone',
    osVersion: '18',
    appVersion: '1.0.0',
    displayName: 'My iPhone',
    publicKey: SPKI,
    keyHardwareLevel: 'secure_enclave',
    pushProvider: 'apns',
    pushToken: 'secret-push',
    attestationStatus: 'not_checked',
    attestedAt: null,
    lastSeenAt: new Date('2026-12-06T09:00:00.000Z'),
    status: 'active',
    revokedAt: null,
    revokeReason: null,
    createdAt: new Date('2026-12-01T09:00:00.000Z'),
    updatedAt: new Date('2026-12-01T09:00:00.000Z'),
  };

  it("list returns only the user's devices as views (no key / push token), newest first", async () => {
    const s = setup();
    s.prisma.device.findMany.mockResolvedValue([device]);
    const views = await s.service.list(USER_ID);
    expect(s.prisma.device.findMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      orderBy: { createdAt: 'desc' },
    });
    expect(views).toEqual([toDeviceView(device as never)]);
    expect(views[0]).toMatchObject({
      lastSeenAt: '2026-12-06T09:00:00.000Z',
      createdAt: '2026-12-01T09:00:00.000Z',
    });
    expect(JSON.stringify(views)).not.toContain('secret-push');
    expect(JSON.stringify(views)).not.toContain(SPKI);
  });

  it('list returns [] for a user without devices', async () => {
    const s = setup();
    s.prisma.device.findMany.mockResolvedValue([]);
    await expect(s.service.list(USER_ID)).resolves.toEqual([]);
  });

  it('revoke marks the device revoked, revokes its refresh tokens and audits', async () => {
    const s = setup();
    s.prisma.device.findFirst.mockResolvedValue(device);
    await s.service.revoke(USER_ID, 'dev-1', 'user_removed', ctx, 'dev-actor');
    expect(s.prisma.device.findFirst).toHaveBeenCalledWith({
      where: { id: 'dev-1', userId: USER_ID },
    });
    expect(s.tx.device.update).toHaveBeenCalledWith({
      where: { id: 'dev-1' },
      data: expect.objectContaining({
        status: 'revoked',
        revokeReason: 'user_removed',
        pushToken: null,
        pushProvider: null,
      }),
    });
    expect(s.refreshTokens.revokeForDevice).toHaveBeenCalledWith(
      'dev-1',
      'device_revoked',
      s.tx,
    );
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.DEVICE_REVOKED,
        actorId: USER_ID,
        targetId: 'dev-1',
        deviceId: 'dev-actor',
        metadata: { reason: 'user_removed' },
      }),
    );
  });

  it('revoke audits the revoked device id when no actor device is given', async () => {
    const s = setup();
    s.prisma.device.findFirst.mockResolvedValue(device);
    await s.service.revoke(USER_ID, 'dev-1', 'sign_out', ctx);
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-1' }),
    );
  });

  it('revoke is idempotent for an already revoked device (no writes, no audit)', async () => {
    const s = setup();
    s.prisma.device.findFirst.mockResolvedValue({
      ...device,
      status: 'revoked',
    });
    await expect(
      s.service.revoke(USER_ID, 'dev-1', 'x', ctx),
    ).resolves.toBeUndefined();
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.audit.record).not.toHaveBeenCalled();
  });

  it("cannot revoke another user's device: 404 NOT_FOUND (query is scoped by userId)", async () => {
    const s = setup();
    s.prisma.device.findFirst.mockResolvedValue(null);
    await expectApiError(
      s.service.revoke('other-user', 'dev-1', 'x', ctx),
      404,
      ErrorCode.NOT_FOUND,
    );
    expect(s.prisma.device.findFirst).toHaveBeenCalledWith({
      where: { id: 'dev-1', userId: 'other-user' },
    });
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('DevicesService.updatePushToken (Phase 4)', () => {
  it('sets the token, moving it away from any other device row first; audits without the token', async () => {
    const s = setup();
    s.tx.device.updateMany.mockResolvedValue({ count: 1 });
    await s.service.updatePushToken(
      USER_ID,
      NEW_DEVICE_ID,
      { pushProvider: 'fcm', pushToken: 'fcm-token-123456' },
      ctx,
    );
    expect(s.tx.device.findFirst).toHaveBeenCalledWith({
      where: { id: NEW_DEVICE_ID, userId: USER_ID, status: 'active' },
      select: { id: true },
    });
    expect(s.tx.device.updateMany).toHaveBeenCalledWith({
      where: { pushToken: 'fcm-token-123456', id: { not: NEW_DEVICE_ID } },
      data: { pushToken: null, pushProvider: null },
    });
    expect(s.tx.device.update).toHaveBeenCalledWith({
      where: { id: NEW_DEVICE_ID },
      data: { pushToken: 'fcm-token-123456', pushProvider: 'fcm' },
    });
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.DEVICE_PUSH_TOKEN_UPDATED,
        metadata: {
          provider: 'fcm',
          cleared: false,
          movedFromOtherDevice: true,
        },
      }),
    );
    expect(JSON.stringify(s.audit.record.mock.calls)).not.toContain(
      'fcm-token-123456',
    );
  });

  it('null/null clears the token without touching other rows', async () => {
    const s = setup();
    await s.service.updatePushToken(
      USER_ID,
      NEW_DEVICE_ID,
      { pushProvider: null, pushToken: null },
      ctx,
    );
    expect(s.tx.device.updateMany).not.toHaveBeenCalled();
    expect(s.tx.device.update).toHaveBeenCalledWith({
      where: { id: NEW_DEVICE_ID },
      data: { pushToken: null, pushProvider: null },
    });
  });

  it('device not active / not mine -> 404, nothing written', async () => {
    const s = setup();
    s.tx.device.findFirst.mockResolvedValue(null);
    await expectApiError(
      s.service.updatePushToken(
        USER_ID,
        NEW_DEVICE_ID,
        { pushProvider: 'apns', pushToken: 'ab'.repeat(32) },
        ctx,
      ),
      404,
      ErrorCode.NOT_FOUND,
    );
    expect(s.tx.device.update).not.toHaveBeenCalled();
    expect(s.audit.record).not.toHaveBeenCalled();
  });
});

describe('DevicesService - Phase 5', () => {
  const OTHER_ID = '0193a1b2-0000-7000-8000-0000000000bb';
  const ADMIN_ID = '0193a1b2-0000-7000-8000-0000000000ad';

  function deviceRow(over: Record<string, unknown> = {}) {
    return {
      id: OTHER_ID,
      userId: USER_ID,
      platform: 'android',
      model: 'Pixel 7',
      osVersion: '14',
      appVersion: '1.0.0',
      displayName: 'Old phone',
      publicKey: SPKI,
      keyHardwareLevel: 'tee',
      pushProvider: null,
      pushToken: null,
      attestationStatus: 'not_checked',
      attestedAt: null,
      lastSeenAt: NOW,
      status: 'active',
      revokedAt: null,
      revokeReason: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...over,
    };
  }

  it('toDeviceView marks the current device and exposes the revoke reason', () => {
    const view = toDeviceView(
      deviceRow({ status: 'revoked', revokeReason: 'admin_revoked' }) as never,
      OTHER_ID,
    );
    expect(view.isCurrent).toBe(true);
    expect(view.revokeReason).toBe('admin_revoked');
    expect(toDeviceView(deviceRow() as never).isCurrent).toBe(false);
  });

  it('list(userId, current) flags only the calling device', async () => {
    const s = setup();
    s.prisma.device.findMany.mockResolvedValue([
      deviceRow(),
      deviceRow({ id: NEW_DEVICE_ID }),
    ]);
    const views = await s.service.list(USER_ID, NEW_DEVICE_ID);
    expect(views.map((v) => v.isCurrent)).toEqual([false, true]);
  });

  describe('rename', () => {
    function withUpdate(s: ReturnType<typeof setup>, rows: unknown[]) {
      const updateManyAndReturn = vi.fn().mockResolvedValue(rows);
      (s.prisma.device as Record<string, unknown>).updateManyAndReturn =
        updateManyAndReturn;
      return updateManyAndReturn;
    }

    it('renames my active device, audited (no name in the audit)', async () => {
      const s = setup();
      const update = withUpdate(s, [deviceRow({ displayName: 'Work phone' })]);
      const view = await s.service.rename(
        USER_ID,
        OTHER_ID,
        'Work phone',
        NEW_DEVICE_ID,
        ctx,
      );
      expect(view.displayName).toBe('Work phone');
      expect(update).toHaveBeenCalledWith({
        where: { id: OTHER_ID, userId: USER_ID, status: 'active' },
        data: { displayName: 'Work phone' },
      });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.DEVICE_RENAMED,
          targetId: OTHER_ID,
          deviceId: NEW_DEVICE_ID,
          metadata: { self: false },
        }),
      );
      expect(JSON.stringify(s.audit.record.mock.calls)).not.toContain(
        'Work phone',
      );
    });

    it("someone else's / revoked / unknown device -> 404, nothing audited", async () => {
      const s = setup();
      withUpdate(s, []);
      await expectApiError(
        s.service.rename(USER_ID, OTHER_ID, 'x', NEW_DEVICE_ID, ctx),
        404,
        ErrorCode.NOT_FOUND,
      );
      expect(s.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('admin', () => {
    function adminSetup(device: unknown, userExists = true) {
      const s = setup();
      const prisma = s.prisma as Record<string, unknown>;
      (prisma.device as Record<string, unknown>).findUnique = vi
        .fn()
        .mockResolvedValue(device);
      prisma.user = {
        findUnique: vi
          .fn()
          .mockResolvedValue(userExists ? { id: USER_ID } : null),
      };
      s.tx.device.update.mockResolvedValue(
        deviceRow({ status: 'revoked', revokedAt: NOW, revokeReason: 'admin_revoked' }),
      );
      return s;
    }

    it('listForAdmin: unknown user -> 404; otherwise every device (no current flag)', async () => {
      const missing = adminSetup(null, false);
      await expectApiError(
        missing.service.listForAdmin(USER_ID),
        404,
        ErrorCode.NOT_FOUND,
      );
      const s = adminSetup(null);
      s.prisma.device.findMany.mockResolvedValue([deviceRow()]);
      const views = await s.service.listForAdmin(USER_ID);
      expect(views).toHaveLength(1);
      expect(views[0]?.isCurrent).toBe(false);
    });

    it('adminRevoke: device + tokens off in one transaction, audited as admin, user emailed', async () => {
      const s = adminSetup(
        deviceRow({ user: { email: 'alice@example.com' } }),
      );
      const view = await s.service.adminRevoke(ADMIN_ID, OTHER_ID, 'lost', ctx);
      expect(view.status).toBe('revoked');
      expect(view.revokeReason).toBe('admin_revoked');
      expect(s.tx.device.update).toHaveBeenCalledWith({
        where: { id: OTHER_ID },
        data: expect.objectContaining({
          status: 'revoked',
          revokeReason: 'admin_revoked',
          pushToken: null,
          pushProvider: null,
        }),
      });
      expect(s.refreshTokens.revokeForDevice).toHaveBeenCalledWith(
        OTHER_ID,
        'device_revoked',
        s.tx,
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_DEVICE_REVOKED,
          actorType: 'admin',
          actorId: ADMIN_ID,
          targetId: OTHER_ID,
          metadata: { userId: USER_ID, reasonGiven: true },
        }),
      );
      expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'alice@example.com',
        'device_revoked_admin',
        expect.objectContaining({ deviceName: 'Old phone' }),
      );
    });

    it('adminRevoke: already revoked -> idempotent, nothing written; unknown -> 404', async () => {
      const s = adminSetup(
        deviceRow({ status: 'revoked', user: { email: 'a@b.co' } }),
      );
      expect((await s.service.adminRevoke(ADMIN_ID, OTHER_ID, undefined, ctx)).status).toBe('revoked');
      expect(s.tx.device.update).not.toHaveBeenCalled();
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
      const missing = adminSetup(null);
      await expectApiError(
        missing.service.adminRevoke(ADMIN_ID, OTHER_ID, undefined, ctx),
        404,
        ErrorCode.NOT_FOUND,
      );
    });
  });

  describe('recovery registration (doc 4.8)', () => {
    it.each([
      [undefined, 'recovery_code'],
      ['assisted', 'assisted'],
    ] as const)(
      'recoveryMethod %s -> recovery_completed email with method %s and the revoked count',
      async (method, expected) => {
        const s = setup({
          ticket: {
            userId: USER_ID,
            nonce: NONCE,
            purpose: 'recovery',
            ...(method ? { recoveryMethod: method } : {}),
          },
          others: [{ id: OTHER_ID }, { id: 'x' }],
          activeCount: 2,
        });
        await s.service.register(baseInput(), ctx);
        expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
          'alice@example.com',
          'recovery_completed',
          expect.objectContaining({ revokedDevices: 2, method: expected }),
        );
      },
    );

    it('a normal first device gets no recovery email', async () => {
      const s = setup();
      await s.service.register(baseInput(), ctx);
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalledWith(
        expect.anything(),
        'recovery_completed',
        expect.anything(),
      );
    });
  });
});
