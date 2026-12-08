import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { uuidOrNull } from '../audit/sanitize.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { requestContextFrom } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import {
  publicKeyFromSpki,
  signedRequestMessage,
  verifyP256Signature,
} from './public-key.js';

export const SIGNATURE_HEADERS = {
  deviceId: 'x-oneauth-device-id',
  timestamp: 'x-oneauth-timestamp',
  nonce: 'x-oneauth-nonce',
  signature: 'x-oneauth-signature',
} as const;

const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const TIMESTAMP_PATTERN = /^\d{9,11}$/;
const LAST_SEEN_UPDATE_MS = 5 * 60_000;

export interface SignedDevice {
  id: string;
  userId: string;
}

export interface SignedRequest extends Request {
  auth?: AuthContext;
  signedDevice?: SignedDevice;
}

function header(req: Request, name: string): string | null {
  const value = req.headers[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Proof of possession for sensitive endpoints (doc 7.4, similar in spirit to
 * DPoP): the request must be signed with the registered device key over
 *   "ONEAUTH-SIG-V1\n" + METHOD + "\n" + path(+query) + "\n" + timestamp + "\n" + nonce
 * - timestamp: Unix seconds, within +-DEVICE_SIGNATURE_MAX_SKEW_SECONDS
 * - nonce: single use (stored in Valkey for the skew window) -> no replay
 * - device must be active; if an access token is present, it must belong to
 *   the same device.
 * Every failure is audited (device.signature_failed) and answers 401.
 */
@Injectable()
export class DeviceSignatureGuard implements CanActivate {
  private readonly skewSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.skewSeconds = config.get('DEVICE_SIGNATURE_MAX_SKEW_SECONDS', {
      infer: true,
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<SignedRequest>();
    const deviceId = uuidOrNull(header(req, SIGNATURE_HEADERS.deviceId));
    const timestamp = header(req, SIGNATURE_HEADERS.timestamp);
    const nonce = header(req, SIGNATURE_HEADERS.nonce);
    const signature = this.signatureOf(req);

    if (!deviceId || !timestamp || !nonce || !signature)
      return this.reject(req, deviceId, 'missing_headers');
    if (!TIMESTAMP_PATTERN.test(timestamp) || !NONCE_PATTERN.test(nonce))
      return this.reject(req, deviceId, 'malformed_headers');

    const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
    if (skew > this.skewSeconds)
      return this.reject(req, deviceId, 'timestamp_out_of_window');

    if (req.auth && req.auth.deviceId !== deviceId)
      return this.reject(req, deviceId, 'device_mismatch');

    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      select: {
        id: true,
        userId: true,
        status: true,
        publicKey: true,
        lastSeenAt: true,
        user: { select: { status: true } },
      },
    });
    if (
      !device ||
      device.status !== 'active' ||
      device.user.status !== 'active'
    ) {
      return this.reject(req, deviceId, 'device_not_active');
    }

    const message = this.messageOf(req, timestamp, nonce);
    if (!message) return this.reject(req, deviceId, 'malformed_body');
    let publicKey;
    try {
      publicKey = publicKeyFromSpki(device.publicKey);
    } catch {
      return this.reject(req, deviceId, 'stored_key_invalid', device.userId);
    }
    if (!verifyP256Signature(publicKey, message, signature)) {
      return this.reject(req, deviceId, 'bad_signature', device.userId);
    }

    // Single-use nonce. Kept a little longer than the accepted window.
    let fresh: string | null;
    try {
      fresh = await this.redis.set(
        `devsig:nonce:${deviceId}:${nonce}`,
        '1',
        'EX',
        this.skewSeconds * 2 + 5,
        'NX',
      );
    } catch {
      throw ApiError.serviceUnavailable();
    }
    if (fresh === null)
      return this.reject(req, deviceId, 'nonce_replayed', device.userId);

    if (
      !device.lastSeenAt ||
      Date.now() - device.lastSeenAt.getTime() > LAST_SEEN_UPDATE_MS
    ) {
      await this.prisma.device.update({
        where: { id: device.id },
        data: { lastSeenAt: new Date() },
      });
    }
    req.signedDevice = { id: device.id, userId: device.userId };
    return true;
  }

  /** Signature to verify: the X-OneAuth-Signature header by default. */
  protected signatureOf(req: SignedRequest): string | null {
    return header(req, SIGNATURE_HEADERS.signature);
  }

  /**
   * Signed message: the generic request string by default. A subclass may
   * bind the signature to the request body instead (null = malformed body).
   */
  protected messageOf(
    req: SignedRequest,
    timestamp: string,
    nonce: string,
  ): Buffer | null {
    return signedRequestMessage(req.method, req.originalUrl, timestamp, nonce);
  }

  private async reject(
    req: Request,
    deviceId: string | null,
    reason: string,
    userId?: string,
  ): Promise<never> {
    await this.audit.record({
      eventType: AuditEvent.DEVICE_SIGNATURE_FAILED,
      result: 'denied',
      actorType: userId ? 'user' : 'anonymous',
      actorId: userId ?? null,
      deviceId,
      ctx: requestContextFrom(req),
      metadata: { reason, method: req.method, path: req.path },
    });
    throw new ApiError(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.DEVICE_SIGNATURE_INVALID,
      'The device signature is missing or invalid.',
    );
  }
}
