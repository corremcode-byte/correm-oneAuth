import { z } from 'zod';
import { CHALLENGE_DECISIONS } from './challenge.types.js';

export const challengeIdParamSchema = z
  .object({ id: z.uuid('must be a UUID') })
  .strict();

/**
 * POST /challenges/:id/response. The signature (base64, DER or raw r||s)
 * covers ONEAUTH-CHALLENGE-V1 / id / decision / number / timestamp / nonce,
 * with timestamp + nonce taken from the device-signed request headers.
 */
export const challengeResponseSchema = z
  .object({
    decision: z.enum(CHALLENGE_DECISIONS),
    number: z
      .string()
      .regex(/^\d{2}$/, 'must be the 2-digit number')
      .optional(),
    signature: z.string().min(16).max(200),
  })
  .strict()
  .refine((v) => v.decision !== 'approve' || v.number !== undefined, {
    message: 'is required to approve',
    path: ['number'],
  });
export type ChallengeResponseInput = z.output<typeof challengeResponseSchema>;

/** Requester status token, sent in the X-OneAuth-Challenge-Token header. */
export const CHALLENGE_TOKEN_HEADER = 'x-oneauth-challenge-token';
export const challengeTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, 'invalid challenge token');
