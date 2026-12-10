import * as LocalAuthentication from 'expo-local-authentication';

/**
 * App lock via biometrics or the device PIN/pattern/passcode
 * (expo-local-authentication, doc 9.6). Device credential fallback is
 * allowed so users without biometrics can still unlock with their PIN.
 */
export type LockCapability =
  /** Biometrics or a device credential is set up. */
  | 'available'
  /** No screen lock at all: OneAuth cannot protect itself. */
  | 'not_enrolled'
  /** No hardware/OS support. */
  | 'unsupported';

export async function getLockCapability(): Promise<LockCapability> {
  const [hasHardware, level] = await Promise.all([
    LocalAuthentication.hasHardwareAsync(),
    LocalAuthentication.getEnrolledLevelAsync(),
  ]);
  if (level !== LocalAuthentication.SecurityLevel.NONE) return 'available';
  return hasHardware ? 'not_enrolled' : 'unsupported';
}

export type UnlockResult =
  | { ok: true }
  | { ok: false; reason: 'canceled' | 'failed' | 'lockout' | 'unavailable' };

/**
 * `preferDeviceCredential` (Stitch "Use PIN"): there is no credential-only
 * mode in expo-local-authentication, so the SAME OS prompt is opened with
 * text that points to its built-in "Use PIN" (Android) / "Use Passcode"
 * (iOS) button. The device PIN / pattern / password is always accepted.
 */
export async function authenticate(
  promptMessage: string,
  options: { preferDeviceCredential?: boolean } = {},
): Promise<UnlockResult> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage,
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
    ...(options.preferDeviceCredential
      ? {
          promptDescription: 'Tap "Use PIN" to enter your phone PIN, pattern or password.',
          fallbackLabel: 'Use Passcode',
        }
      : {}),
  });
  if (result.success) return { ok: true };
  switch (result.error) {
    case 'user_cancel':
    case 'system_cancel':
    case 'app_cancel':
    case 'user_fallback':
      return { ok: false, reason: 'canceled' };
    case 'lockout':
      return { ok: false, reason: 'lockout' };
    case 'not_enrolled':
    case 'not_available':
    case 'passcode_not_set':
      return { ok: false, reason: 'unavailable' };
    default:
      return { ok: false, reason: 'failed' };
  }
}
