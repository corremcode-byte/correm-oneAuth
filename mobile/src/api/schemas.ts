import { z } from 'zod';

/**
 * Response schemas for the backend contract (backend/src/accounts,
 * devices, tokens). `z.object` strips unknown keys, so a newer backend that
 * ADDS fields does not break the app; removed/renamed fields fail loudly
 * (ApiError kind `invalid_response`).
 */

export const otpRequiredSchema = z.object({
  status: z.literal('otp_required'),
  otpId: z.string().min(10).max(64),
  expiresIn: z.number().int().positive(),
});
export type OtpRequired = z.output<typeof otpRequiredSchema>;

export const deviceRegistrationRequiredSchema = z.object({
  status: z.literal('device_registration_required'),
  registrationTicket: z.string().min(20).max(200),
  nonce: z.string().min(8).max(200),
  expiresIn: z.number().int().positive(),
});
export type DeviceRegistrationRequired = z.output<
  typeof deviceRegistrationRequiredSchema
>;

export const otpResentSchema = z.object({ status: z.literal('otp_resent') });

export const tokenPairSchema = z.object({
  tokenType: z.literal('Bearer'),
  accessToken: z.string().min(20),
  expiresIn: z.number().int().positive(),
  refreshToken: z.string().min(20).max(200),
  refreshTokenExpiresAt: z.string(),
});
export type TokenPair = z.output<typeof tokenPairSchema>;

export const hardwareLevelSchema = z.enum([
  'secure_enclave',
  'strongbox',
  'tee',
  'software',
]);

export const deviceViewSchema = z.object({
  id: z.string().min(1),
  platform: z.string(),
  model: z.string().nullable(),
  osVersion: z.string().nullable(),
  appVersion: z.string().nullable(),
  displayName: z.string().nullable(),
  keyHardwareLevel: z.string(),
  attestationStatus: z.string(),
  status: z.string(),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
  /** Phase 5 (optional: older backends do not send them). */
  isCurrent: z.boolean().optional(),
  revokeReason: z.string().nullable().optional(),
});
export type DeviceView = z.output<typeof deviceViewSchema>;

export const registerDeviceResultSchema = z.object({
  device: deviceViewSchema,
  tokens: tokenPairSchema,
  recoveryCodes: z.array(z.string().min(1)).optional(),
});
export type RegisterDeviceResult = z.output<typeof registerDeviceResultSchema>;

export const devicesListSchema = z.object({
  devices: z.array(deviceViewSchema),
});

export const meSchema = z.object({
  id: z.string().min(1),
  email: z.string(),
  name: z.string().nullable(),
  role: z.string(),
  status: z.string(),
  emailVerifiedAt: z.string().nullable(),
  passwordChangedAt: z.string().nullable(),
  createdAt: z.string(),
  currentDeviceId: z.string(),
  unusedRecoveryCodes: z.number().int().nonnegative(),
});
export type Me = z.output<typeof meSchema>;

export const recoveryCodesSchema = z.object({
  recoveryCodes: z.array(z.string().min(1)).min(1),
});

export const acceptedSchema = z.object({ status: z.literal('accepted') });
export const passwordResetDoneSchema = z.object({
  status: z.literal('password_reset'),
});
export const inviteAcceptedSchema = z.object({ status: z.literal('active') });

/** 204 No Content. */
export const noContentSchema = z.undefined();

// ---------------------------------------------------- Phase 4: approvals ----

/**
 * POST /auth/login when the account already has a device (doc 4.3): this
 * phone shows `number`; the registered phone types it to approve.
 * `challengeToken` (secret, memory only) polls GET /auth/challenge-status.
 */
export const approvalRequiredSchema = z.object({
  status: z.literal('approval_required'),
  challengeId: z.string().min(1).max(64),
  challengeToken: z.string().min(20).max(200),
  number: z.string().regex(/^\d{2}$/),
  expiresIn: z.number().int().nonnegative(),
  expiresAt: z.string(),
  fallback: z.string().optional(),
});
export type ApprovalRequired = z.output<typeof approvalRequiredSchema>;

export const loginResultSchema = z.discriminatedUnion('status', [
  otpRequiredSchema,
  approvalRequiredSchema,
]);
export type LoginResult = z.output<typeof loginResultSchema>;

/** Backend ChallengeStatus; unknown future values are tolerated as strings. */
export type ChallengeStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'not_me'
  | 'failed'
  | 'expired'
  | 'cancelled';

/** What the approving phone sees (backend ChallengeView). No number in it. */
export const challengeViewSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.string(),
  requestingApplication: z.string(),
  status: z.string(),
  context: z.object({
    ip: z.string().nullable(),
    location: z.string(),
    browser: z.string(),
  }),
  createdAt: z.string(),
  expiresAt: z.string(),
  expiresIn: z.number().int().nonnegative(),
  remainingAttempts: z.number().int().nonnegative(),
});
export type ChallengeView = z.output<typeof challengeViewSchema>;

export const pendingChallengesSchema = z.object({
  challenges: z.array(challengeViewSchema),
});

export const challengeAnswerSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
});
export type ChallengeAnswer = z.output<typeof challengeAnswerSchema>;

/** GET /auth/challenge-status (new phone, polling). */
export const challengePollSchema = z.union([
  z.object({
    status: z.literal('pending'),
    number: z.string().regex(/^\d{2}$/),
    expiresIn: z.number().int().nonnegative(),
    expiresAt: z.string(),
  }),
  z.object({
    status: z.literal('approved'),
    registrationTicket: z.string().min(20).max(200),
    nonce: z.string().min(8).max(200),
    expiresIn: z.number().int().positive(),
  }),
  z.object({
    status: z.enum(['completed', 'denied', 'not_me', 'failed', 'expired', 'cancelled']),
  }),
]);
export type ChallengePoll = z.output<typeof challengePollSchema>;

export const challengeCancelSchema = z.object({ status: z.string() });

// ------------------------------------- Phase 5: backup, recovery, devices ----

/** GET /backups/latest | /backups/:version (device-signed). Opaque ciphertext. */
export const backupDownloadSchema = z.object({
  version: z.number().int().positive(),
  formatVersion: z.number().int(),
  cipher: z.string(),
  kdf: z.unknown(),
  wrappedVaultKey: z.string(),
  ciphertext: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.string(),
  createdByDeviceId: z.string().nullable(),
});
export type BackupDownload = z.output<typeof backupDownloadSchema>;

export const backupMetadataSchema = z.object({
  version: z.number().int().positive(),
  formatVersion: z.number().int(),
  cipher: z.string(),
  kdfAlgorithm: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.string(),
  createdByDevice: z
    .object({ id: z.string(), displayName: z.string().nullable() })
    .nullable(),
});
export type BackupMetadata = z.output<typeof backupMetadataSchema>;

export const backupListSchema = z.object({
  backups: z.array(backupMetadataSchema),
  latestVersion: z.number().int().positive().nullable(),
  keepVersions: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
});
export type BackupList = z.output<typeof backupListSchema>;

export const backupUploadResultSchema = z.object({
  version: z.number().int().positive(),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.string(),
  prunedVersions: z.number().int().nonnegative(),
});
export type BackupUploadResult = z.output<typeof backupUploadResultSchema>;

export const backupsDeletedSchema = z.object({ deleted: z.number().int().nonnegative() });

export const recoveryCodesStatusSchema = z.object({
  remaining: z.number().int().nonnegative(),
  total: z.number().int().positive(),
  low: z.boolean(),
});
export type RecoveryCodesStatus = z.output<typeof recoveryCodesStatusSchema>;

/** Signed-in view of an assisted-recovery request (no hashes, no notes). */
export const recoveryRequestViewSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  requestedAt: z.string(),
  delayUntil: z.string(),
  expiresAt: z.string(),
  decidedAt: z.string().nullable(),
  ticketExpiresAt: z.string().nullable(),
});
export type RecoveryRequestView = z.output<typeof recoveryRequestViewSchema>;

export const recoveryRequestsSchema = z.object({
  requests: z.array(recoveryRequestViewSchema),
});

export const recoveryRequestReceivedSchema = z.object({
  status: z.literal('request_received'),
});

export const recoveryRequestCancelledSchema = z.object({
  status: z.literal('cancelled'),
});
