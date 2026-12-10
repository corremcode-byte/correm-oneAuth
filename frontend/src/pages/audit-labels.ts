import type { Tone } from '../components/ui/Display';

/** Human labels for common audit events (others show the raw event type). */
const LABELS: Record<string, string> = {
  'auth.login.success': 'App sign-in succeeded',
  'auth.login.failure': 'App sign-in failed',
  'challenge.approved': 'Push approval approved',
  'challenge.denied': 'Push approval denied',
  'challenge.not_me': '"This wasn\'t me" reported',
  'token.reuse_detected': 'Refresh-token reuse blocked',
  'device.registered': 'Device registered',
  'device.revoked': 'Device revoked',
  'recovery.requested': 'Assisted recovery requested',
  'admin.login.success': 'Admin console sign-in',
  'admin.login.failure': 'Admin console sign-in failed',
  'admin.logout': 'Admin console sign-out',
  'admin.user.invited': 'User invited',
  'admin.user.disabled': 'User disabled',
  'admin.user.enabled': 'User enabled',
  'admin.user.force_signout': 'User signed out everywhere',
  'admin.policy.updated': 'Security policy changed',
  'admin.device.revoked': 'Device revoked by admin',
  'admin.session.revoked': 'Admin session revoked',
  'admin.audit.exported': 'Audit log exported',
  // Phase 7 / final phase
  'device.attestation_checked': 'Device integrity checked',
  'device.integrity_blocked': 'Blocked: device failed integrity',
  'device.app_assertion_failed': 'App Attest assertion rejected',
  'device.signature_failed': 'Device signature rejected',
  'risk.alert': 'Risk alert',
  'risk.lock_applied': 'Risk lock applied',
};

export function eventLabel(eventType: string): string {
  return LABELS[eventType] ?? eventType;
}

export function resultTone(result: string): Tone {
  if (result === 'success') return 'success';
  if (result === 'denied') return 'error';
  if (result === 'failure') return 'warning';
  return 'neutral';
}
