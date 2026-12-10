/** Response shapes of the OneAuth admin API (backend/src/admin-*). */

export interface AdminSessionInfo {
  user: { id: string; email: string; name: string | null; role: 'superadmin' };
  session: {
    id: string;
    /** push | recovery_code */
    authMethod: string;
    createdAt: string;
    idleExpiresAt: string;
    absoluteExpiresAt: string;
    reauthUntil: string | null;
  };
  csrfToken: string;
}

export interface LoginStarted {
  status: 'approval_required';
  challengeId: string;
  challengeToken: string;
  number: string;
  expiresIn: number;
  expiresAt: string;
  fallback: 'recovery_code';
}

export type LoginStatus =
  | { status: 'pending'; number: string; expiresIn: number; expiresAt: string }
  | { status: 'approved'; session: AdminSessionInfo }
  | { status: 'denied' | 'expired' | 'failed' | 'cancelled' | 'completed' };

export interface ReauthStarted {
  challengeId: string;
  number: string;
  expiresIn: number;
  expiresAt: string;
}

export type ReauthStatus =
  | { status: 'pending'; expiresIn: number; expiresAt: string }
  | { status: 'approved'; reauthUntil: string }
  | { status: 'denied' | 'expired' | 'failed' | 'cancelled' };

export type UserStatus = 'invited' | 'active' | 'locked' | 'disabled' | 'deleted';
export type UserRole = 'user' | 'superadmin';

export interface AdminUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  status: UserStatus;
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
  lockedUntil: string | null;
  failedLoginCount: number;
  activeDevices: number;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Device {
  id: string;
  /** android | ios */
  platform: string;
  model: string | null;
  osVersion: string | null;
  appVersion: string | null;
  displayName: string | null;
  /** secure_enclave | strongbox | tee | software */
  keyHardwareLevel: string;
  attestationStatus: string;
  /** active | revoked */
  status: string;
  lastSeenAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  isCurrent: boolean;
  revokeReason: string | null;
}

export interface DeviceWithUser extends Device {
  user: { id: string; email: string; name: string | null };
}

export interface AppSession {
  deviceId: string;
  deviceName: string;
  platform: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}

export interface AdminSessionView {
  id: string;
  user: { id: string; email: string; name: string | null };
  authMethod: string;
  approvedByDevice: { id: string; name: string } | null;
  ip: string | null;
  browser: string;
  createdAt: string;
  lastSeenAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  active: boolean;
  isCurrent?: boolean;
}

export interface UserDetail {
  user: AdminUser;
  appSessions: AppSession[];
  adminSessions: AdminSessionView[];
  recoveryCodesLeft: number;
}

export interface AuditItem {
  id: string;
  occurredAt: string;
  eventType: string;
  /** success | failure | denied */
  result: string;
  actorType: string;
  actorId: string | null;
  actorEmail: string | null;
  targetType: string | null;
  targetId: string | null;
  targetEmail: string | null;
  deviceId: string | null;
  applicationId: string | null;
  ip: string | null;
  requestId: string | null;
  metadata: unknown;
}

export interface RecoveryRequest {
  id: string;
  /** pending | approved | rejected | expired | completed | cancelled */
  status: string;
  requestedAt: string;
  delayUntil: string;
  expiresAt: string;
  decidedAt: string | null;
  ticketExpiresAt: string | null;
  user: { id: string; email: string; status: string };
  reason: string | null;
  notes: string | null;
  decidedBy: string | null;
  ip: string | null;
  canApprove: boolean;
}

export interface DailyPoint {
  day: string;
  approvals: number;
  denials: number;
}

export interface AdminAlert {
  /** Phase 7 adds 'risk' (a risk / abuse rule fired; see `rule`). */
  kind: 'token_reuse' | 'not_me' | 'pending_recovery' | 'risk';
  occurredAt: string;
  userId: string | null;
  email: string | null;
  ip: string | null;
  targetId: string | null;
  /** Phase 7, kind 'risk' only. */
  rule?: string;
  summary?: string;
}

export interface AdminStats {
  generatedAt: string;
  users: { total: number; active: number; invited: number; locked: number; disabled: number };
  devices: { active: number; attested: number };
  today: { approvals: number; denials: number; failedLogins: number };
  pendingRecovery: number;
  series: DailyPoint[];
  alerts: AdminAlert[];
}

export interface SecurityPolicies {
  id: string | null;
  selfSignup: boolean;
  allowedEmailDomains: string[];
  maxDevices: number;
  attestationMode: 'off' | 'monitor' | 'enforce';
  passwordPolicy: { minLength: number; maxLength: number; blocklist: boolean };
  lockoutPolicy: {
    maxFailedAttempts: number;
    baseLockSeconds: number;
    maxLockSeconds: number;
    ipMaxFailedAttempts: number;
    ipWindowSeconds: number;
    approvalMaxDenials: number;
    approvalDenialWindowSeconds: number;
    approvalLockSeconds: number;
    notMeLockSeconds: number;
  };
  sessionPolicy: {
    refreshIdleDays: number;
    refreshAbsoluteDays: number;
    refreshReuseGraceSeconds: number;
    adminIdleMinutes: number;
    adminAbsoluteHours: number;
  };
  minAppVersion: { android: string; ios: string };
  recoveryPolicy: { assistedDelayHours: number; requestTtlHours: number; ticketTtlHours: number };
  /** Phase 7 risk / abuse rules (absent on older servers). */
  riskPolicy?: RiskPolicy;
}

/** Same fields as backend riskPolicySchema (policy.schema.ts). */
export interface RiskPolicy {
  enabled: boolean;
  denialAlertThreshold: number;
  denialWindowMinutes: number;
  deviceBurstThreshold: number;
  deviceBurstWindowMinutes: number;
  impossibleTravelEnabled: boolean;
  impossibleTravelWindowMinutes: number;
  stuffingAccountsPerIp: number;
  stuffingIpsPerAccount: number;
  stuffingWindowMinutes: number;
  stuffingLockMinutes: number;
  alertEmailEnabled: boolean;
  alertEmailIntervalMinutes: number;
}

export type EditablePolicies = Omit<SecurityPolicies, 'id'>;
