import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Device } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import { compareVersions } from '../policies/policy.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RecoveryCodesService } from '../recovery/recovery-codes.service.js';
import { RiskService } from '../risk/risk.service.js';
import { AccessTokenService } from '../tokens/access-token.service.js';
import {
  APP_SCOPE,
  RefreshTokenService,
  type TokenPair,
} from '../tokens/refresh-token.service.js';
import {
  ATTESTATION_VERIFIER,
  type AttestationOutcome,
  type AttestationReport,
  type AttestationVerifier,
} from './attestation.js';
import type {
  PushTokenInput,
  RegisterDeviceInput,
} from './devices.schemas.js';
import {
  parseP256PublicKey,
  registrationMessage,
  verifyP256Signature,
} from './public-key.js';
import { RegistrationTicketService } from './registration-ticket.service.js';

export interface DeviceView {
  id: string;
  platform: string;
  model: string | null;
  osVersion: string | null;
  appVersion: string | null;
  displayName: string | null;
  keyHardwareLevel: string;
  attestationStatus: string;
  status: string;
  lastSeenAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  /** Phase 5: true for the device that made the request. */
  isCurrent: boolean;
  /** Phase 5: why a revoked device was revoked (removed_by_user, admin_revoked ...). */
  revokeReason: string | null;
}

export interface RegisterDeviceResult {
  device: DeviceView;
  tokens: TokenPair;
  /** Present only when new codes were generated: show once, never again. */
  recoveryCodes?: string[];
}

export function toDeviceView(
  device: Device,
  currentDeviceId?: string,
): DeviceView {
  return {
    id: device.id,
    platform: device.platform,
    model: device.model,
    osVersion: device.osVersion,
    appVersion: device.appVersion,
    displayName: device.displayName,
    keyHardwareLevel: device.keyHardwareLevel,
    attestationStatus: device.attestationStatus,
    status: device.status,
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
    createdAt: device.createdAt.toISOString(),
    revokedAt: device.revokedAt?.toISOString() ?? null,
    isCurrent: device.id === currentDeviceId,
    revokeReason: device.revokeReason,
  };
}

/** Device Registry (B2) - registration skeleton per doc 4.3, list, revoke. */
@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tickets: RegistrationTicketService,
    private readonly policies: PoliciesService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly accessTokens: AccessTokenService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Inject(ATTESTATION_VERIFIER)
    private readonly attestation: AttestationVerifier,
    /** Phase 7: device-burst rule (optional for unit tests). */
    @Optional() private readonly risk?: RiskService,
  ) {}

  async register(
    input: RegisterDeviceInput,
    ctx: RequestContext,
  ): Promise<RegisterDeviceResult> {
    const fail = async (
      error: ApiError,
      reason: string,
      userId?: string,
    ): Promise<never> => {
      await this.audit.record({
        eventType: AuditEvent.DEVICE_REGISTRATION_FAILED,
        result: 'failure',
        actorType: userId ? 'user' : 'anonymous',
        actorId: userId ?? null,
        ctx,
        metadata: { reason, platform: input.platform },
      });
      throw error;
    };

    const ticket = await this.tickets.peek(input.registrationTicket);
    if (!ticket) {
      return fail(
        new ApiError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.REGISTRATION_TICKET_INVALID,
          'The registration ticket is invalid or expired. Sign in again.',
        ),
        'ticket_invalid',
      );
    }

    const key = parseP256PublicKey(input.publicKey);
    if (!key) {
      return fail(
        new ApiError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.INVALID_PUBLIC_KEY,
          'The public key must be an EC P-256 key (SPKI or JWK).',
        ),
        'invalid_public_key',
        ticket.userId,
      );
    }
    if (
      !verifyP256Signature(
        key.key,
        registrationMessage(ticket.nonce),
        input.signature,
      )
    ) {
      return fail(
        new ApiError(
          HttpStatus.UNAUTHORIZED,
          ErrorCode.DEVICE_SIGNATURE_INVALID,
          'The signature over the registration nonce is invalid.',
        ),
        'bad_signature',
        ticket.userId,
      );
    }

    const policy = await this.policies.get();
    const minVersion = policy.minAppVersion[input.platform];
    if (compareVersions(input.appVersion ?? '0.0.0', minVersion) < 0) {
      return fail(
        new ApiError(
          426 /* Upgrade Required (not in HttpStatus) */,
          ErrorCode.APP_UPDATE_REQUIRED,
          'This app version is no longer supported. Update the app.',
          { minVersion },
        ),
        'app_version_too_old',
        ticket.userId,
      );
    }

    const attestationInput = {
      platform: input.platform,
      attestation: input.attestation,
      nonce: ticket.nonce,
      mode: policy.attestationMode,
      // Phase 7: extra evidence for the real verifiers.
      ...(input.keyAttestationChain
        ? { keyAttestationChain: input.keyAttestationChain }
        : {}),
      ...(input.appAttestKeyId ? { appAttestKeyId: input.appAttestKeyId } : {}),
      keyHardwareLevel: input.keyHardwareLevel,
      publicKeySpki: key.spki,
    };
    const report: AttestationReport = this.attestation.verifyDetailed
      ? await this.attestation.verifyDetailed(attestationInput)
      : {
          outcome: await this.attestation.verify(attestationInput),
          reasons: [],
          checks: {},
        };
    let attestationStatus: AttestationOutcome = report.outcome;
    if (policy.attestationMode !== 'off') {
      // Monitor + enforce: every verdict is audited (monitor never blocks).
      await this.audit.record({
        eventType: AuditEvent.DEVICE_ATTESTATION_CHECKED,
        result: report.outcome === 'passed' ? 'success' : 'failure',
        actorType: 'user',
        actorId: ticket.userId,
        ctx,
        metadata: {
          mode: policy.attestationMode,
          platform: input.platform,
          outcome: report.outcome,
          reasons: report.reasons,
          checks: report.checks,
        },
      });
    }
    if (
      policy.attestationMode === 'enforce' &&
      (attestationStatus !== 'passed' || input.keyHardwareLevel === 'software')
    ) {
      return fail(
        new ApiError(
          HttpStatus.FORBIDDEN,
          ErrorCode.ATTESTATION_FAILED,
          'Device integrity could not be verified.',
        ),
        'attestation_failed',
        ticket.userId,
      );
    }
    if (policy.attestationMode === 'off') attestationStatus = 'not_checked';

    // Single use: only now (after all cheap checks) consume the ticket.
    if (!(await this.tickets.consume(input.registrationTicket))) {
      return fail(
        new ApiError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.REGISTRATION_TICKET_INVALID,
          'The registration ticket is invalid or expired. Sign in again.',
        ),
        'ticket_already_used',
        ticket.userId,
      );
    }

    const outcome = await this.prisma.$transaction(async (tx) => {
      // Serialise registrations of the same user (max_devices race).
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${ticket.userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: ticket.userId } });
      if (!user || user.status !== 'active')
        return { error: 'user_not_active' as const };

      const activeCount = await tx.device.count({
        where: { userId: user.id, status: 'active' },
      });
      let revokedOthers = 0;
      if (ticket.purpose === 'first_device' && activeCount > 0) {
        return { error: 'approval_required' as const, userId: user.id };
      }
      if (ticket.purpose === 'recovery') {
        // Doc 4.8: lost phone -> old devices revoked, their tokens disabled.
        const others = await tx.device.findMany({
          where: { userId: user.id, status: 'active' },
          select: { id: true },
        });
        for (const other of others) {
          await tx.device.update({
            where: { id: other.id },
            data: {
              status: 'revoked',
              revokedAt: new Date(),
              revokeReason: 'recovered_on_new_device',
              pushToken: null,
              pushProvider: null,
            },
          });
          await this.refreshTokens.revokeForDevice(
            other.id,
            'device_revoked',
            tx,
          );
        }
        revokedOthers = others.length;
      } else if (activeCount >= policy.maxDevices) {
        return { error: 'max_devices' as const, userId: user.id };
      }

      if (input.pushToken) {
        // A push token belongs to one app install: move it from any old row.
        await tx.device.updateMany({
          where: { pushToken: input.pushToken },
          data: { pushToken: null, pushProvider: null },
        });
      }
      const device = await tx.device.create({
        data: {
          userId: user.id,
          platform: input.platform,
          model: input.model ?? null,
          osVersion: input.osVersion ?? null,
          appVersion: input.appVersion ?? null,
          displayName: input.displayName ?? input.model ?? null,
          publicKey: key.spki,
          keyHardwareLevel: input.keyHardwareLevel,
          pushProvider: input.pushProvider ?? null,
          pushToken: input.pushToken ?? null,
          attestationStatus,
          attestedAt: attestationStatus === 'passed' ? new Date() : null,
          // Phase 7 (iOS): keep the attested App Attest key for assertions.
          ...(attestationStatus === 'passed' && report.appAttestPublicKey
            ? { appAttestPublicKey: report.appAttestPublicKey, appAttestCounter: 0 }
            : {}),
          lastSeenAt: new Date(),
        },
      });
      const refresh = await this.refreshTokens.issueForNewSession(tx, {
        userId: user.id,
        deviceId: device.id,
      });
      const codes =
        (await this.recoveryCodes.countUnused(user.id, tx)) === 0
          ? await this.recoveryCodes.generate(user.id, tx)
          : undefined;
      await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });
      return { device, refresh, codes, email: user.email, revokedOthers };
    });

    if ('error' in outcome) {
      if (outcome.error === 'approval_required') {
        return fail(
          new ApiError(
            HttpStatus.CONFLICT,
            ErrorCode.APPROVAL_REQUIRED,
            'This account already has a device. Sign in again and approve this phone from your other device.',
            {
              nextStep: 'approval_required',
              fallback: 'POST /auth/recovery/use',
            },
          ),
          'approval_required',
          outcome.userId,
        );
      }
      if (outcome.error === 'max_devices') {
        return fail(
          new ApiError(
            HttpStatus.CONFLICT,
            ErrorCode.MAX_DEVICES_REACHED,
            'The maximum number of devices is reached. Remove a device first.',
            {
              maxDevices: policy.maxDevices,
            },
          ),
          'max_devices_reached',
          outcome.userId,
        );
      }
      return fail(
        new ApiError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.REGISTRATION_TICKET_INVALID,
          'The registration ticket is invalid or expired. Sign in again.',
        ),
        'user_not_active',
        ticket.userId,
      );
    }

    const access = await this.accessTokens.sign({
      userId: ticket.userId,
      deviceId: outcome.device.id,
      scope: APP_SCOPE,
    });
    await this.audit.record({
      eventType: AuditEvent.DEVICE_REGISTERED,
      result: 'success',
      actorType: 'user',
      actorId: ticket.userId,
      targetType: 'device',
      targetId: outcome.device.id,
      deviceId: outcome.device.id,
      ctx,
      metadata: {
        platform: input.platform,
        keyHardwareLevel: input.keyHardwareLevel,
        attestationStatus,
        purpose: ticket.purpose,
        revokedOtherDevices: outcome.revokedOthers,
        recoveryCodesIssued: outcome.codes !== undefined,
      },
    });
    await this.risk?.recordDeviceRegistered(
      ticket.userId,
      outcome.device.id,
      ctx,
    );
    if (outcome.codes) {
      await this.audit.record({
        eventType: AuditEvent.RECOVERY_CODES_GENERATED,
        result: 'success',
        actorType: 'user',
        actorId: ticket.userId,
        deviceId: outcome.device.id,
        ctx,
        metadata: {
          count: outcome.codes.length,
          trigger: 'device_registration',
        },
      });
    }
    await this.notifications.sendEmailBestEffort(outcome.email, 'new_device', {
      deviceName: outcome.device.displayName ?? 'Unnamed device',
      platform: outcome.device.platform,
      at: outcome.device.createdAt.toISOString(),
    });
    if (ticket.purpose === 'recovery') {
      // Phase 5 (doc 4.8): lost-phone recovery is a security event of its own.
      await this.notifications.sendEmailBestEffort(
        outcome.email,
        'recovery_completed',
        {
          at: outcome.device.createdAt.toISOString(),
          deviceName: outcome.device.displayName ?? 'Unnamed device',
          revokedDevices: outcome.revokedOthers,
          method: ticket.recoveryMethod ?? 'recovery_code',
        },
      );
    }

    return {
      device: toDeviceView(outcome.device, outcome.device.id),
      tokens: {
        tokenType: 'Bearer',
        accessToken: access.token,
        expiresIn: access.expiresIn,
        refreshToken: outcome.refresh.refreshToken,
        refreshTokenExpiresAt: outcome.refresh.expiresAt.toISOString(),
      },
      ...(outcome.codes ? { recoveryCodes: outcome.codes } : {}),
    };
  }

  async list(userId: string, currentDeviceId?: string): Promise<DeviceView[]> {
    const devices = await this.prisma.device.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return devices.map((device) => toDeviceView(device, currentDeviceId));
  }

  /** PATCH /devices/:id - rename one of my active devices (device-signed). */
  async rename(
    userId: string,
    deviceId: string,
    displayName: string,
    actorDeviceId: string,
    ctx: RequestContext,
  ): Promise<DeviceView> {
    const updated = await this.prisma.device.updateManyAndReturn({
      where: { id: deviceId, userId, status: 'active' },
      data: { displayName },
    });
    const device = updated[0];
    if (!device) throw ApiError.notFound('Device not found.');
    await this.audit.record({
      eventType: AuditEvent.DEVICE_RENAMED,
      result: 'success',
      actorType: 'user',
      actorId: userId,
      targetType: 'device',
      targetId: deviceId,
      deviceId: actorDeviceId,
      ctx,
      metadata: { self: deviceId === actorDeviceId },
    });
    return toDeviceView(device, actorDeviceId);
  }

  /** Superadmin: devices of any user (doc 4.11 "Devices: view per user"). */
  async listForAdmin(userId: string): Promise<DeviceView[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw ApiError.notFound('User not found.');
    return this.list(userId);
  }

  /**
   * Superadmin remote revoke (doc 4.9 / 4.11): device + refresh tokens off,
   * audited, the user is emailed. The phone wipes itself when it next calls
   * the API (401 DEVICE_REVOKED).
   */
  async adminRevoke(
    adminUserId: string,
    deviceId: string,
    reason: string | undefined,
    ctx: RequestContext,
  ): Promise<DeviceView> {
    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      include: { user: { select: { email: true } } },
    });
    if (!device) throw ApiError.notFound('Device not found.');
    if (device.status === 'revoked') return toDeviceView(device); // idempotent
    const revoked = await this.prisma.$transaction(async (tx) => {
      const row = await tx.device.update({
        where: { id: deviceId },
        data: {
          status: 'revoked',
          revokedAt: new Date(),
          revokeReason: 'admin_revoked',
          pushToken: null,
          pushProvider: null,
        },
      });
      await this.refreshTokens.revokeForDevice(deviceId, 'device_revoked', tx);
      return row;
    });
    await this.audit.record({
      eventType: AuditEvent.ADMIN_DEVICE_REVOKED,
      result: 'success',
      actorType: 'admin',
      actorId: adminUserId,
      targetType: 'device',
      targetId: deviceId,
      ctx,
      metadata: {
        userId: device.userId,
        reasonGiven: reason !== undefined,
      },
    });
    await this.notifications.sendEmailBestEffort(
      device.user.email,
      'device_revoked_admin',
      {
        deviceName: device.displayName ?? device.model ?? 'A device',
        at: (revoked.revokedAt ?? new Date()).toISOString(),
      },
    );
    return toDeviceView(revoked);
  }

  /** Revokes a device and all its refresh tokens (sign-out / remote removal). */
  async revoke(
    userId: string,
    deviceId: string,
    reason: string,
    ctx: RequestContext,
    actorDeviceId?: string,
  ): Promise<void> {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, userId },
    });
    if (!device) throw ApiError.notFound('Device not found.');
    if (device.status === 'revoked') return; // idempotent
    await this.prisma.$transaction(async (tx) => {
      await tx.device.update({
        where: { id: deviceId },
        data: {
          status: 'revoked',
          revokedAt: new Date(),
          revokeReason: reason,
          pushToken: null,
          pushProvider: null,
        },
      });
      await this.refreshTokens.revokeForDevice(deviceId, 'device_revoked', tx);
    });
    await this.audit.record({
      eventType: AuditEvent.DEVICE_REVOKED,
      result: 'success',
      actorType: 'user',
      actorId: userId,
      targetType: 'device',
      targetId: deviceId,
      deviceId: actorDeviceId ?? deviceId,
      ctx,
      metadata: { reason },
    });
  }

  /**
   * PATCH /devices/me/push-token (device-signed). A token can belong to one
   * device only: if a reinstall left it on an older row, it is moved here.
   * null/null clears it (push off; approvals still work by pull).
   */
  async updatePushToken(
    userId: string,
    deviceId: string,
    input: PushTokenInput,
    ctx: RequestContext,
  ): Promise<void> {
    const movedFrom = await this.prisma.$transaction(async (tx) => {
      const device = await tx.device.findFirst({
        where: { id: deviceId, userId, status: 'active' },
        select: { id: true },
      });
      if (!device) throw ApiError.notFound('Device not found.');
      let moved = 0;
      if (input.pushToken !== null) {
        const others = await tx.device.updateMany({
          where: { pushToken: input.pushToken, id: { not: deviceId } },
          data: { pushToken: null, pushProvider: null },
        });
        moved = others.count;
      }
      await tx.device.update({
        where: { id: deviceId },
        data: {
          pushToken: input.pushToken,
          pushProvider: input.pushProvider,
        },
      });
      return moved;
    });
    await this.audit.record({
      eventType: AuditEvent.DEVICE_PUSH_TOKEN_UPDATED,
      result: 'success',
      actorType: 'user',
      actorId: userId,
      targetType: 'device',
      targetId: deviceId,
      deviceId,
      ctx,
      metadata: {
        provider: input.pushProvider,
        cleared: input.pushToken === null,
        movedFromOtherDevice: movedFrom > 0,
      },
    });
  }
}
