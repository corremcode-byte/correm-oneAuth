/**
 * Strict per-route limits for auth endpoints (doc B12 / 9.10), on top of the
 * global per-IP limit. Keys:
 *   ip      - client IP
 *   account - SHA-256 of the normalised email in the request body
 *   device  - X-OneAuth-Device-Id header or the access token's device
 *   user    - authenticated user id
 * A rule is skipped when one of its keys is not available for the request.
 */
export type RateLimitKey = 'ip' | 'account' | 'device' | 'user';

export interface RateLimitRule {
  by: RateLimitKey[];
  limit: number;
  windowSeconds: number;
}

export const AUTH_RATE_LIMITS = {
  login: [
    { by: ['ip'], limit: 30, windowSeconds: 60 },
    { by: ['ip', 'account'], limit: 5, windowSeconds: 60 },
    { by: ['account'], limit: 30, windowSeconds: 3_600 },
  ],
  register: [
    { by: ['ip'], limit: 5, windowSeconds: 60 },
    { by: ['account'], limit: 3, windowSeconds: 900 },
  ],
  verifyOtp: [{ by: ['ip'], limit: 10, windowSeconds: 60 }],
  resendOtp: [{ by: ['ip'], limit: 5, windowSeconds: 60 }],
  passwordForgot: [
    { by: ['ip'], limit: 5, windowSeconds: 60 },
    { by: ['account'], limit: 3, windowSeconds: 900 },
  ],
  passwordReset: [{ by: ['ip'], limit: 10, windowSeconds: 60 }],
  inviteAccept: [{ by: ['ip'], limit: 10, windowSeconds: 60 }],
  passwordChange: [{ by: ['user'], limit: 5, windowSeconds: 300 }],
  refresh: [
    { by: ['ip'], limit: 60, windowSeconds: 60 },
    { by: ['device'], limit: 20, windowSeconds: 60 },
  ],
  logout: [{ by: ['ip'], limit: 30, windowSeconds: 60 }],
  recoveryUse: [
    { by: ['ip'], limit: 5, windowSeconds: 60 },
    { by: ['account'], limit: 5, windowSeconds: 900 },
  ],
  recoveryCodes: [{ by: ['user'], limit: 3, windowSeconds: 3_600 }],
  deviceRegister: [{ by: ['ip'], limit: 10, windowSeconds: 60 }],
  deviceSensitive: [{ by: ['device'], limit: 30, windowSeconds: 60 }],
  me: [{ by: ['user'], limit: 120, windowSeconds: 60 }],
  // Phase 4: push approvals (doc 9.x MFA fatigue + B12)
  challengeRead: [{ by: ['device'], limit: 60, windowSeconds: 60 }],
  challengeRespond: [
    { by: ['device'], limit: 20, windowSeconds: 60 },
    { by: ['user'], limit: 30, windowSeconds: 300 },
  ],
  challengeStatus: [{ by: ['ip'], limit: 90, windowSeconds: 60 }],
  pushToken: [{ by: ['device'], limit: 10, windowSeconds: 60 }],
  admin: [{ by: ['user'], limit: 120, windowSeconds: 60 }],
} as const satisfies Record<string, readonly RateLimitRule[]>;

export type AuthRateLimitName = keyof typeof AUTH_RATE_LIMITS;
