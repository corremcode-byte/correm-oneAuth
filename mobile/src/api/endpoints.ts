import type { ApiClient } from './client';
import {
  acceptedSchema,
  challengeAnswerSchema,
  challengeCancelSchema,
  challengePollSchema,
  challengeViewSchema,
  loginResultSchema,
  pendingChallengesSchema,
  deviceRegistrationRequiredSchema,
  devicesListSchema,
  inviteAcceptedSchema,
  meSchema,
  noContentSchema,
  otpRequiredSchema,
  otpResentSchema,
  passwordResetDoneSchema,
  recoveryCodesSchema,
  registerDeviceResultSchema,
} from './schemas';
import { challengeResponseMessage, type ChallengeDecision } from './signing';

/**
 * Typed wrappers for every backend endpoint the app uses (contract:
 * backend/src/accounts/auth.controller.ts, me.controller.ts,
 * devices/devices.controller.ts + their zod schemas). Request bodies are
 * strict on the server: send ONLY these fields.
 */

export type Platform = 'android' | 'ios';
export type KeyHardwareLevel = 'secure_enclave' | 'strongbox' | 'tee' | 'software';

export interface RegisterDeviceBody {
  registrationTicket: string;
  /** SPKI DER, base64. */
  publicKey: string;
  /** base64 signature over `ONEAUTH-DEVICE-REGISTRATION-V1\n<nonce>`. */
  signature: string;
  platform: Platform;
  keyHardwareLevel: KeyHardwareLevel;
  model?: string;
  osVersion?: string;
  /** MAJOR.MINOR.PATCH */
  appVersion?: string;
  displayName?: string;
  /** Must be sent together with pushToken (Phase 4). */
  pushProvider?: 'fcm' | 'apns';
  pushToken?: string;
  attestation?: string;
}

export const PROMPTS = {
  removeDevice: 'Confirm removing this device',
  recoveryCodes: 'Confirm creating new recovery codes',
  viewApprovals: 'Confirm to see sign-in requests',
  approve: 'Confirm to approve this sign-in',
  deny: 'Confirm to deny this sign-in',
  notMe: 'Confirm to report this sign-in',
  pushToken: 'Confirm to turn on sign-in notifications',
} as const;

/** Header of the new phone's single-purpose polling token (never in a URL). */
export const CHALLENGE_TOKEN_HEADER = 'X-OneAuth-Challenge-Token';

export type PushProvider = 'fcm' | 'apns';

const DECISION_PROMPT: Record<ChallengeDecision, string> = {
  approve: PROMPTS.approve,
  deny: PROMPTS.deny,
  not_me: PROMPTS.notMe,
};

export function createAuthApi(client: ApiClient) {
  return {
    login: (email: string, password: string) =>
      client.request({
        method: 'POST',
        path: '/auth/login',
        body: { email, password },
        // Phase 4: an account with a device answers `approval_required`.
        schema: loginResultSchema,
      }),

    verifyOtp: (otpId: string, code: string) =>
      client.request({
        method: 'POST',
        path: '/auth/verify-otp',
        body: { otpId, code },
        schema: deviceRegistrationRequiredSchema,
      }),

    resendOtp: (otpId: string) =>
      client.request({
        method: 'POST',
        path: '/auth/otp/resend',
        body: { otpId },
        schema: otpResentSchema,
      }),

    registerDevice: (body: RegisterDeviceBody) =>
      client.request({
        method: 'POST',
        path: '/devices',
        body: stripUndefined(body),
        schema: registerDeviceResultSchema,
      }),

    useRecoveryCode: (email: string, password: string, recoveryCode: string) =>
      client.request({
        method: 'POST',
        path: '/auth/recovery/use',
        body: { email, password, recoveryCode },
        schema: otpRequiredSchema,
      }),

    logout: () =>
      client.request({
        method: 'POST',
        path: '/auth/logout',
        auth: 'bearer',
        schema: noContentSchema,
      }),

    me: () =>
      client.request({
        method: 'GET',
        path: '/me',
        auth: 'bearer',
        schema: meSchema,
      }),

    listDevices: () =>
      client.request({
        method: 'GET',
        path: '/devices',
        auth: 'bearer',
        schema: devicesListSchema,
      }),

    removeDevice: (deviceId: string) =>
      client.request({
        method: 'DELETE',
        path: `/devices/${encodeURIComponent(deviceId)}`,
        auth: 'bearer',
        signed: true,
        signPrompt: PROMPTS.removeDevice,
        schema: noContentSchema,
      }),

    regenerateRecoveryCodes: () =>
      client.request({
        method: 'POST',
        path: '/me/recovery-codes',
        auth: 'bearer',
        signed: true,
        signPrompt: PROMPTS.recoveryCodes,
        schema: recoveryCodesSchema,
      }),

    changePassword: (currentPassword: string, newPassword: string) =>
      client.request({
        method: 'POST',
        path: '/auth/password/change',
        auth: 'bearer',
        body: { currentPassword, newPassword },
        schema: noContentSchema,
      }),

    forgotPassword: (email: string) =>
      client.request({
        method: 'POST',
        path: '/auth/password/forgot',
        body: { email },
        schema: acceptedSchema,
      }),

    resetPassword: (token: string, newPassword: string) =>
      client.request({
        method: 'POST',
        path: '/auth/password/reset',
        body: { token, newPassword },
        schema: passwordResetDoneSchema,
      }),

    acceptInvite: (token: string, password: string, name?: string) =>
      client.request({
        method: 'POST',
        path: '/auth/invite/accept',
        body: stripUndefined({ token, password, name }),
        schema: inviteAcceptedSchema,
      }),

    // ------------------------------------------------ Phase 4: approvals ----

    /** Approving phone: open requests (bearer + device-signed GET). */
    pendingChallenges: () =>
      client.request({
        method: 'GET',
        path: '/challenges/pending',
        auth: 'bearer',
        signed: true,
        signPrompt: PROMPTS.viewApprovals,
        schema: pendingChallengesSchema,
        // A signed GET costs a biometric prompt: never retry it silently.
        retry: false,
      }),

    getChallenge: (challengeId: string) =>
      client.request({
        method: 'GET',
        path: `/challenges/${encodeURIComponent(challengeId)}`,
        auth: 'bearer',
        signed: true,
        signPrompt: PROMPTS.viewApprovals,
        schema: challengeViewSchema,
        retry: false,
      }),

    /**
     * Approve (with the typed number) / deny / "this wasn't me". ONE device
     * signature in the body covers id + decision + number + timestamp + nonce.
     */
    respondChallenge: (
      challengeId: string,
      decision: ChallengeDecision,
      number?: string,
    ) =>
      client.request({
        method: 'POST',
        path: `/challenges/${encodeURIComponent(challengeId)}/response`,
        auth: 'bearer',
        body:
          decision === 'approve' ? { decision, number: number ?? '' } : { decision },
        signedBody: {
          field: 'signature',
          message: (timestamp, nonce) =>
            challengeResponseMessage(
              challengeId,
              decision,
              number ?? '',
              timestamp,
              nonce,
            ),
        },
        signPrompt: DECISION_PROMPT[decision],
        schema: challengeAnswerSchema,
      }),

    /** New phone: has the other device approved me yet? */
    challengeStatus: (challengeToken: string) =>
      client.request({
        method: 'GET',
        path: '/auth/challenge-status',
        headers: { [CHALLENGE_TOKEN_HEADER]: challengeToken },
        schema: challengePollSchema,
        // The poll loop itself retries; keep each poll short.
        retry: false,
      }),

    cancelChallenge: (challengeToken: string) =>
      client.request({
        method: 'DELETE',
        path: '/auth/challenge-status',
        headers: { [CHALLENGE_TOKEN_HEADER]: challengeToken },
        schema: challengeCancelSchema,
      }),

    /** FCM / APNs token of THIS device (null + null turns push off). */
    updatePushToken: (pushProvider: PushProvider | null, pushToken: string | null) =>
      client.request({
        method: 'PATCH',
        path: '/devices/me/push-token',
        auth: 'bearer',
        signed: true,
        signPrompt: PROMPTS.pushToken,
        body: { pushProvider, pushToken },
        schema: noContentSchema,
      }),
  };
}

export type AuthApi = ReturnType<typeof createAuthApi>;

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}
