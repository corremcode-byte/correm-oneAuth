import { create } from 'zustand';
import type { SessionEndReason } from '../api/client';
import type { Me } from '../api/schemas';

/**
 * Auth UI state. Holds NO raw credentials: the refresh token lives only in
 * secure storage and the access token only inside the ApiClient. The
 * registration ticket / OTP id are short-lived flow handles (memory only).
 * Recovery codes are kept in memory just long enough to be shown once.
 */
export type AuthStatus = 'booting' | 'signedOut' | 'local' | 'signedIn';

export interface PendingOtp {
  /** Shown as "code sent to …"; masked in the UI. */
  email: string;
  otpId: string;
  purpose: 'sign_in' | 'recovery';
  expiresAt: number;
  /** Earliest time "Resend code" is enabled. */
  resendAvailableAt: number;
}

/**
 * Phase 4: this NEW phone waits until the registered phone approves it.
 * `challengeToken` is a short-lived secret: memory only, never logged.
 */
export interface PendingApproval {
  challengeId: string;
  challengeToken: string;
  /** The two digits to type on the other phone. */
  number: string;
  /** Local deadline (ms epoch) computed from `expiresIn` (clock-skew safe). */
  expiresAt: number;
}

export interface PendingRegistration {
  registrationTicket: string;
  nonce: string;
  expiresAt: number;
}

interface AuthState {
  status: AuthStatus;
  user: Me | null;
  deviceId: string | null;
  pendingOtp: PendingOtp | null;
  pendingRegistration: PendingRegistration | null;
  pendingApproval: PendingApproval | null;
  recoveryCodesToShow: string[] | null;
  sessionEnded: SessionEndReason | null;

  setStatus(status: AuthStatus): void;
  startOtp(pending: PendingOtp): void;
  updateOtp(patch: Partial<PendingOtp>): void;
  setPendingRegistration(pending: PendingRegistration): void;
  startApproval(pending: PendingApproval): void;
  clearApproval(): void;
  completeSignIn(args: { deviceId: string; recoveryCodes?: string[] }): void;
  setUser(user: Me | null): void;
  showRecoveryCodes(codes: string[]): void;
  confirmRecoveryCodesSaved(): void;
  endSession(reason: SessionEndReason): void;
  acknowledgeSessionEnded(): void;
  enterLocalMode(): void;
  reset(): void;
}

const initial = {
  status: 'booting' as AuthStatus,
  user: null,
  deviceId: null,
  pendingOtp: null,
  pendingRegistration: null,
  pendingApproval: null,
  recoveryCodesToShow: null,
  sessionEnded: null,
};

export const useAuthStore = create<AuthState>()((set) => ({
  ...initial,
  setStatus: (status) => set({ status }),
  startOtp: (pendingOtp) =>
    set({
      pendingOtp,
      pendingRegistration: null,
      pendingApproval: null,
      sessionEnded: null,
    }),
  updateOtp: (patch) =>
    set((s) => (s.pendingOtp ? { pendingOtp: { ...s.pendingOtp, ...patch } } : s)),
  setPendingRegistration: (pendingRegistration) =>
    set({ pendingRegistration, pendingOtp: null, pendingApproval: null }),
  startApproval: (pendingApproval) =>
    set({
      pendingApproval,
      pendingOtp: null,
      pendingRegistration: null,
      sessionEnded: null,
    }),
  clearApproval: () => set({ pendingApproval: null }),
  completeSignIn: ({ deviceId, recoveryCodes }) =>
    set({
      status: 'signedIn',
      deviceId,
      pendingOtp: null,
      pendingRegistration: null,
      pendingApproval: null,
      sessionEnded: null,
      recoveryCodesToShow:
        recoveryCodes && recoveryCodes.length > 0 ? recoveryCodes : null,
    }),
  setUser: (user) => set({ user }),
  showRecoveryCodes: (codes) => set({ recoveryCodesToShow: codes }),
  confirmRecoveryCodesSaved: () => set({ recoveryCodesToShow: null }),
  endSession: (reason) =>
    set({
      ...initial,
      status: 'signedOut',
      sessionEnded: reason === 'signed_out' ? null : reason,
    }),
  acknowledgeSessionEnded: () => set({ sessionEnded: null }),
  enterLocalMode: () => set({ ...initial, status: 'local' }),
  reset: () => set({ ...initial, status: 'signedOut' }),
}));

/** "a***@example.com" for display. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  return `${local[0]}${'*'.repeat(Math.max(2, Math.min(local.length - 1, 6)))}@${domain}`;
}
