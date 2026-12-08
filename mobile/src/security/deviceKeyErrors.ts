/**
 * App-level view of device-key failures (pure TS, no native imports, so the
 * API client and tests can use it). Native codes: modules/device-key
 * `DeviceKeyErrorCode`.
 */
export type DeviceKeyErrorKind =
  /** Biometric enrolment changed / key permanently invalidated -> sign in again. */
  | 'invalidated'
  /** No key on this device (deleted, reinstalled, never registered). */
  | 'not_found'
  /** The user cancelled the biometric / PIN prompt. */
  | 'canceled'
  /** Wrong biometric too often / locked out. */
  | 'auth_failed'
  /** No screen lock / biometrics set up. */
  | 'auth_unavailable'
  /** No secure hardware (device not supported). */
  | 'hardware_unavailable'
  | 'failed';

export class DeviceKeyError extends Error {
  constructor(
    public readonly kind: DeviceKeyErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'DeviceKeyError';
  }
}

export function isDeviceKeyError(error: unknown): error is DeviceKeyError {
  return error instanceof DeviceKeyError;
}

const NATIVE_CODE_TO_KIND: Record<string, DeviceKeyErrorKind> = {
  ERR_DEVICE_KEY_NOT_FOUND: 'not_found',
  ERR_DEVICE_KEY_INVALIDATED: 'invalidated',
  ERR_DEVICE_KEY_USER_CANCELED: 'canceled',
  ERR_DEVICE_KEY_AUTH_FAILED: 'auth_failed',
  ERR_DEVICE_KEY_AUTH_UNAVAILABLE: 'auth_unavailable',
  ERR_DEVICE_KEY_HARDWARE_UNAVAILABLE: 'hardware_unavailable',
  ERR_DEVICE_KEY_INVALID_INPUT: 'failed',
  ERR_DEVICE_KEY_FAILED: 'failed',
};

/** Maps a native rejection (`{code}`) to a DeviceKeyError. Never leaks details. */
export function toDeviceKeyError(error: unknown): DeviceKeyError {
  if (isDeviceKeyError(error)) return error;
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';
  const kind = NATIVE_CODE_TO_KIND[code] ?? 'failed';
  return new DeviceKeyError(kind, MESSAGES[kind]);
}

const MESSAGES: Record<DeviceKeyErrorKind, string> = {
  invalidated:
    'Your biometrics changed, so this device key was switched off for safety. Sign in again.',
  not_found: 'This device is not registered any more. Sign in again.',
  canceled: 'Confirmation cancelled.',
  auth_failed: 'Too many failed attempts. Unlock your phone and try again.',
  auth_unavailable:
    'Set up a screen lock (PIN, fingerprint or face) on this phone to use OneAuth.',
  hardware_unavailable:
    'This phone has no secure key storage, so it cannot be used with OneAuth.',
  failed: 'The device key could not be used. Try again.',
};

export function deviceKeyMessage(kind: DeviceKeyErrorKind): string {
  return MESSAGES[kind];
}
