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
import { verifyAppAssertion } from '../attestation/app-attest.js';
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

/**
 * Final phase (iOS, OPTIONAL — not one of the required SIGNATURE_HEADERS):
 * App Attest assertion (base64 CBOR from generateAssertion) over the exact
 * signed message. Verified only for devices that registered with App
 * Attest; the iOS app does not send it yet (see docs/SECURITY-REVIEW.md).
 */
export const APP_ASSERTION_HEADER = 'x-oneauth-app-assertion';

const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const TIMESTAMP_PATTERN = /^\d{9,11}$/;
const LAST_SEEN_UPDATE_MS = 5 * 60_000;
/** base64, generous cap (a real assertion is ~200-300 bytes). */
const ASSERTION_PATTERN = /^[A-Za-z0-9+/]{20,4096}={0,2}$/;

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
  private readonly appAttest: { teamId: string; bundleId: string } | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.skewSeconds = config.get('DEVICE_SIGNATURE_MAX_SKEW_SECONDS', {
      infer: true,
    });
    const teamId = config.get('APP_ATTEST_TEAM_ID', { infer: true });
    const bundleId = config.get('APP_ATTEST_BUNDLE_ID', { infer: true });
    this.appAttest = teamId && bundleId ? { teamId, bundleId } : null;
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
        appAttestPublicKey: true,
        appAttestCounter: true,
        user: { select: { status: true } },
      },
    });
    if (
      !device ||
      device.status !== 'active' ||
      device.user.status !== 'active'
    ) {
      // Phase 5 (doc 4.8): only a request signed with the revoked device's
      // own key learns that it was revoked (and must wipe its data).
      if (
        device?.status === 'revoked' &&
        this.signedByStoredKey(req, device.publicKey, timestamp, nonce, signature)
      ) {
        await this.audit.record({
          eventType: AuditEvent.DEVICE_SIGNATURE_FAILED,
          result: 'denied',
          actorType: 'user',
          actorId: device.userId,
          deviceId,
          ctx: requestContextFrom(req),
          metadata: { reason: 'device_revoked', method: req.method, path: req.path },
        });
        throw ApiError.deviceRevoked();
      }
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

    // Final phase (iOS): optional App Attest assertion over the same message.
    const assertion = header(req, APP_ASSERTION_HEADER);
    if (assertion !== null && device.appAttestPublicKey && this.appAttest) {
      await this.checkAppAssertion(req, {
        deviceId,
        userId: device.userId,
        assertion,
        message,
        publicKeySpki: device.appAttestPublicKey,
        previousCounter: device.appAttestCounter ?? 0,
      });
    }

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

  /**
   * App Attest assertion: clientData = the exact signed message; counter
   * must grow and is stored atomically (a concurrent / replayed assertion
   * with the same counter loses the compare-and-set).
   */
  private async checkAppAssertion(
    req: SignedRequest,
    a: {
      deviceId: string;
      userId: string;
      assertion: string;
      message: Buffer;
      publicKeySpki: string;
      previousCounter: number;
    },
  ): Promise<void> {
    const result = ASSERTION_PATTERN.test(a.assertion)
      ? verifyAppAssertion({
          assertion: a.assertion,
          clientData: a.message,
          publicKeySpki: a.publicKeySpki,
          previousCounter: a.previousCounter,
          teamId: this.appAttest!.teamId,
          bundleId: this.appAttest!.bundleId,
        })
      : { ok: false, reasons: ['assertion_malformed'] };
    if (result.ok && result.counter !== undefined) {
      const updated = await this.prisma.device.updateMany({
        where: { id: a.deviceId, appAttestCounter: a.previousCounter },
        data: { appAttestCounter: result.counter },
      });
      if (updated.count === 1) return;
      result.reasons.push('counter_race');
    }
    await this.reject(req, a.deviceId, 'app_assertion_invalid', a.userId, {
      eventType: AuditEvent.DEVICE_APP_ASSERTION_FAILED,
      reasons: result.reasons,
    });
  }

  /** Signature to verify: the X-OneAuth-Signature header by default. */
  protected signatureOf(req: SignedRequest): string | null {
    return header(req, SIGNATURE_HEADERS.signature);
  }

  private signedByStoredKey(
    req: SignedRequest,
    spki: string,
    timestamp: string,
    nonce: string,
    signature: string,
  ): boolean {
    const message = this.messageOf(req, timestamp, nonce);
    if (!message) return false;
    try {
      return verifyP256Signature(publicKeyFromSpki(spki), message, signature);
    } catch {
      return false;
    }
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
    extra?: { eventType: typeof AuditEvent.DEVICE_APP_ASSERTION_FAILED; reasons: string[] },
  ): Promise<never> {
    await this.audit.record({
      eventType: extra?.eventType ?? AuditEvent.DEVICE_SIGNATURE_FAILED,
      result: 'denied',
      actorType: userId ? 'user' : 'anonymous',
      actorId: userId ?? null,
      deviceId,
      ctx: requestContextFrom(req),
      metadata: {
        reason,
        method: req.method,
        path: req.path,
        ...(extra ? { reasons: extra.reasons } : {}),
      },
    });
    throw new ApiError(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.DEVICE_SIGNATURE_INVALID,
      'The device signature is missing or invalid.',
    );
  }
}
