/** Audit event names (research doc 8.2: `area.object.action`). */
export const AuditEvent = {
  LOGIN_SUCCESS: 'auth.login.success',
  LOGIN_FAILURE: 'auth.login.failure',
  LOGIN_OTP_REQUIRED: 'auth.login.otp_required',
  LOGIN_APPROVAL_REQUIRED: 'auth.login.approval_required',
  ACCOUNT_LOCKED: 'auth.account.locked',
  OTP_SENT: 'auth.otp.sent',
  OTP_RESENT: 'auth.otp.resent',
  OTP_VERIFIED: 'auth.otp.verified',
  OTP_FAILED: 'auth.otp.failed',
  LOGOUT: 'auth.logout',
  TOKEN_REFRESHED: 'token.refreshed',
  TOKEN_REFRESH_FAILED: 'token.refresh_failed',
  TOKEN_REUSE_DETECTED: 'token.reuse_detected',
  PASSWORD_CHANGED: 'auth.password.changed',
  PASSWORD_CHANGE_FAILED: 'auth.password.change_failed',
  PASSWORD_RESET_REQUESTED: 'auth.password.reset_requested',
  PASSWORD_RESET: 'auth.password.reset',
  USER_REGISTERED: 'user.registered',
  SIGNUP_REQUESTED: 'user.signup_requested',
  INVITE_ACCEPTED: 'user.invite_accepted',
  DEVICE_REGISTERED: 'device.registered',
  DEVICE_REGISTRATION_FAILED: 'device.registration_failed',
  DEVICE_REVOKED: 'device.revoked',
  DEVICE_SIGNATURE_FAILED: 'device.signature_failed',
  RECOVERY_CODES_GENERATED: 'recovery.codes_generated',
  RECOVERY_CODE_USED: 'recovery.code_used',
  RECOVERY_FAILED: 'recovery.failed',
  ADMIN_USER_INVITED: 'admin.user.invited',
  ADMIN_USER_DISABLED: 'admin.user.disabled',
  ADMIN_USER_ENABLED: 'admin.user.enabled',
  ADMIN_USER_UNLOCKED: 'admin.user.unlocked',
  SIGNING_KEY_ROTATED: 'key.signing_rotated',
} as const;

export type AuditEventType = (typeof AuditEvent)[keyof typeof AuditEvent];

export type AuditResult = 'success' | 'failure' | 'denied';
export type AuditActorType = 'user' | 'admin' | 'system' | 'anonymous';
