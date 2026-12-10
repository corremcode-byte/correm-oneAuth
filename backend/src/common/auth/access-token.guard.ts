import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AccessTokenService } from '../../tokens/access-token.service.js';
import { ApiError } from '../errors.js';
import type { AuthenticatedRequest } from './auth-context.js';

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/**
 * Requires a valid ES256 access token AND a still-active user + device.
 * The database check makes "disable user" / "revoke device" effective
 * immediately instead of after the token's 10 minutes.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? BEARER.exec(header) : null;
    if (!match?.[1]) throw ApiError.unauthenticated();

    const claims = await this.accessTokens.verify(match[1]);
    const device = await this.prisma.device.findUnique({
      where: { id: claims.did },
      select: {
        status: true,
        userId: true,
        user: { select: { id: true, email: true, role: true, status: true } },
      },
    });
    // Phase 5: a valid token of a revoked device gets the wipe signal.
    if (device?.userId === claims.sub && device.status === 'revoked') {
      throw ApiError.deviceRevoked();
    }
    if (
      !device ||
      device.userId !== claims.sub ||
      device.status !== 'active' ||
      device.user.status !== 'active'
    ) {
      throw ApiError.unauthenticated(
        'This session is no longer valid. Sign in again.',
      );
    }

    req.auth = {
      userId: device.user.id,
      deviceId: claims.did,
      email: device.user.email,
      role: device.user.role,
      scope: claims.scope,
      tokenId: claims.jti,
    };
    return true;
  }
}
