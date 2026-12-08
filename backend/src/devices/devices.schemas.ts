import { z } from 'zod';
import { publicKeyInputSchema } from './public-key.js';

const shortText = (max: number) => z.string().trim().min(1).max(max);

export const registerDeviceSchema = z
  .object({
    registrationTicket: z.string().min(20).max(200),
    publicKey: publicKeyInputSchema,
    /** Signature over ONEAUTH-DEVICE-REGISTRATION-V1\n<nonce>, base64 (DER or raw r||s). */
    signature: z.string().min(16).max(200),
    platform: z.enum(['android', 'ios']),
    keyHardwareLevel: z.enum([
      'secure_enclave',
      'strongbox',
      'tee',
      'software',
    ]),
    model: shortText(100).optional(),
    osVersion: shortText(50).optional(),
    appVersion: z
      .string()
      .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/, 'must be MAJOR.MINOR.PATCH')
      .optional(),
    displayName: shortText(100).optional(),
    pushProvider: z.enum(['fcm', 'apns']).optional(),
    pushToken: z.string().min(10).max(4096).optional(),
    /** Play Integrity token / App Attest object (verified from Phase 7). */
    attestation: z.string().min(1).max(16_000).optional(),
  })
  .strict()
  .refine(
    (v) => (v.pushProvider === undefined) === (v.pushToken === undefined),
    {
      message: 'pushProvider and pushToken must be sent together',
      path: ['pushToken'],
    },
  );

export type RegisterDeviceInput = z.output<typeof registerDeviceSchema>;

export const deviceIdParamSchema = z
  .object({ id: z.uuid('must be a UUID') })
  .strict();

/** PATCH /devices/me/push-token: set (provider + token) or clear (null). */
export const pushTokenSchema = z.union([
  z
    .object({
      pushProvider: z.enum(['fcm', 'apns']),
      pushToken: z.string().min(10).max(4096),
    })
    .strict(),
  z.object({ pushProvider: z.null(), pushToken: z.null() }).strict(),
]);
export type PushTokenInput = z.output<typeof pushTokenSchema>;
