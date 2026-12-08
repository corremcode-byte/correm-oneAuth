import { Injectable } from '@nestjs/common';
import {
  DeviceSignatureGuard,
  type SignedRequest,
} from '../devices/device-signature.guard.js';
import {
  CHALLENGE_DECISIONS,
  type ChallengeDecision,
  challengeResponseMessage,
} from './challenge.types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Device signature for POST /challenges/:id/response with ONE signature
 * (one biometric prompt on the phone, since every use of the device key
 * needs biometrics): instead of the generic request string, the device signs
 *   ONEAUTH-CHALLENGE-V1 / id / decision / number / timestamp / nonce
 * and sends it as `signature` in the body. Timestamp window, single-use
 * nonce, active device and access-token/device match are enforced exactly
 * like every other device-signed request (base class).
 */
@Injectable()
export class ChallengeResponseSignatureGuard extends DeviceSignatureGuard {
  protected override signatureOf(req: SignedRequest): string | null {
    const signature = (req.body as { signature?: unknown } | undefined)
      ?.signature;
    return typeof signature === 'string' && signature.length > 0
      ? signature
      : null;
  }

  protected override messageOf(
    req: SignedRequest,
    timestamp: string,
    nonce: string,
  ): Buffer | null {
    const id = req.params?.id;
    const body = req.body as { decision?: unknown; number?: unknown };
    if (typeof id !== 'string' || !UUID.test(id)) return null;
    if (!CHALLENGE_DECISIONS.includes(body.decision as ChallengeDecision))
      return null;
    const decision = body.decision as ChallengeDecision;
    let number = '';
    if (decision === 'approve') {
      if (typeof body.number !== 'string' || !/^\d{2}$/.test(body.number))
        return null;
      number = body.number;
    }
    return challengeResponseMessage(id, decision, number, timestamp, nonce);
  }
}
