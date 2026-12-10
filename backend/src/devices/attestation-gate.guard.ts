import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthenticatedRequest } from '../common/auth/auth-context.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { requestContextFrom } from '../common/request-context.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { SignedRequest } from './device-signature.guard.js';

/**
 * Final phase (approved decision): when the attestation policy is
 * `enforce`, a device whose stored attestation result is `failed` (it was
 * registered while the mode was `monitor`) may no longer perform
 * SENSITIVE actions: sign-in approvals, backups, recovery-code
 * regeneration, removing OTHER devices. Off / monitor: no effect.
 *
 * Runs AFTER AccessTokenGuard (and DeviceSignatureGuard when present):
 * the device is the one of the access token (or the signed device).
 * Refresh, profile, push token, rename, cancelling a recovery request and
 * removing THIS device stay allowed (they only protect the user).
 */
@Injectable()
export class AttestationGateGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PoliciesService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest & SignedRequest>();
    const deviceId = req.signedDevice?.id ?? req.auth?.deviceId;
    if (!deviceId) return true; // nothing to judge (the auth guards decide)

    const policy = await this.policies.get();
    if (policy.attestationMode !== 'enforce') return true;

    // Removing THIS phone (sign out) is always allowed.
    // (DELETE /devices/:id is the only gated DELETE with an `id` param.)
    if (req.method === 'DELETE' && req.params?.id === deviceId) return true;

    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      select: { attestationStatus: true, userId: true },
    });
    if (device?.attestationStatus !== 'failed') return true;

    await this.audit.record({
      eventType: AuditEvent.DEVICE_INTEGRITY_BLOCKED,
      result: 'denied',
      actorType: 'user',
      actorId: device.userId,
      deviceId,
      ctx: requestContextFrom(req),
      metadata: { method: req.method, path: req.path, mode: 'enforce' },
    });
    throw new ApiError(
      HttpStatus.FORBIDDEN,
      ErrorCode.ATTESTATION_FAILED,
      'Device integrity could not be verified.',
    );
  }
}
