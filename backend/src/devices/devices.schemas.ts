import { z } from 'zod';
import { hasControlChars } from '../common/text.js';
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
    /**
     * Phase 7 (Android): Keystore key attestation certificate chain of the
     * device key, base64 DER, leaf first. The attestation challenge is the
     * UTF-8 bytes of the registration nonce.
     */
    keyAttestationChain: z
      .array(z.base64().min(100).max(8_000))
      .min(1)
      .max(10)
      .optional(),
    /** Phase 7 (iOS): App Attest key identifier (base64 of 32 bytes). */
    appAttestKeyId: z.base64().min(40).max(64).optional(),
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

/** Phase 5: PATCH /devices/:id - a friendly name ("Work phone"). */
export const renameDeviceSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1, 'is required')
      .max(64)
      .refine((value) => !hasControlChars(value), {
        message: 'must not contain control characters',
      }),
  })
  .strict();
export type RenameDeviceInput = z.output<typeof renameDeviceSchema>;

/** Phase 5: POST /admin/devices/:id/revoke. */
export const adminRevokeDeviceSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((value) => !hasControlChars(value), {
        message: 'must not contain control characters',
      })
      .optional(),
  })
  .strict();
export type AdminRevokeDeviceInput = z.output<typeof adminRevokeDeviceSchema>;
