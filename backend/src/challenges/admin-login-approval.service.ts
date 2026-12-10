import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ChallengeStatus } from './challenge.types.js';
import { ChallengesService } from './challenges.service.js';

export interface AdminLoginChallenge {
  challengeId: string;
  /** Shown on the web admin login screen; typed on the phone. */
  number: string;
  expiresAt: string;
  expiresIn: number;
  /** Phase 6: secret the browser polls with (only when requested). */
  pollToken?: string;
}

/**
 * Web admin sign-in approval (doc 4.6, W1). Phase 4 only provides the service:
 * POST /admin/auth/login + the admin session are built in Phase 6 on top of
 * createLoginChallenge() (after the password check) and getStatus() (poll).
 */
@Injectable()
export class AdminLoginApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly challenges: ChallengesService,
  ) {}

  /** The caller has already verified the password of `userId`. */
  async createLoginChallenge(
    userId: string,
    ctx: RequestContext,
    options: { withPollToken?: boolean } = {},
  ): Promise<AdminLoginChallenge> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, status: true, lockedUntil: true },
    });
    if (!user || user.role !== 'superadmin' || user.status !== 'active')
      throw ApiError.invalidCredentials();
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now())
      throw ApiError.tooManyAttempts(
        (user.lockedUntil.getTime() - Date.now()) / 1000,
      );
    const devices = await this.prisma.device.count({
      where: { userId, status: 'active' },
    });
    if (devices === 0)
      throw new ApiError(
        HttpStatus.CONFLICT,
        ErrorCode.APPROVAL_REQUIRED,
        'Register the OneAuth app on your phone first: admin sign-in needs approval from it.',
        { reason: 'no_active_device' },
      );
    const { challenge, pollToken } = await this.challenges.create({
      userId,
      type: 'login_admin',
      requestingApplication: 'oneauth-admin',
      ctx,
      ...(options.withPollToken ? { withPollToken: true } : {}),
    });
    return {
      challengeId: challenge.id,
      number: challenge.number,
      expiresAt: new Date(challenge.expiresAt).toISOString(),
      expiresIn: Math.ceil((challenge.expiresAt - Date.now()) / 1000),
      ...(pollToken ? { pollToken } : {}),
    };
  }

  /** Status for the waiting admin login screen ("expired" once timed out). */
  async getStatus(
    userId: string,
    challengeId: string,
  ): Promise<ChallengeStatus | 'not_found'> {
    const challenge = await this.challenges.getResult(userId, challengeId);
    if (!challenge || challenge.type !== 'login_admin') return 'not_found';
    if (challenge.status === 'pending' && Date.now() >= challenge.expiresAt)
      return 'expired';
    return challenge.status;
  }
}
