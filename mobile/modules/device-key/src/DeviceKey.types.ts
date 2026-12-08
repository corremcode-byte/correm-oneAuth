/**
 * Public types of the `device-key` Expo module (hardware-bound device key,
 * research doc 3.21 / 5.1 A2 / 9.1 / 9.5).
 *
 * The PRIVATE key never leaves the Secure Enclave (iOS) / Android Keystore.
 * JavaScript only ever sees the public key (SPKI DER, base64) and signatures.
 */

/** Same values the backend accepts in POST /devices `keyHardwareLevel`. */
export type HardwareLevel = 'secure_enclave' | 'strongbox' | 'tee' | 'software';

export interface GenerateKeyOptions {
  /**
   * Every signature requires biometrics / device credential (default true).
   * Only tests/dev tooling may turn this off.
   */
  requireUserAuthentication?: boolean;
  /**
   * Invalidate the key when biometric enrolment changes (default true).
   * iOS: `.biometryCurrentSet` instead of `.userPresence`.
   * Android: `setInvalidatedByBiometricEnrollment(true)`.
   */
  invalidateOnBiometricEnrollment?: boolean;
  /**
   * Android only: base64 challenge for Keystore key attestation (Phase 7).
   * When set, `getAttestationChain()` returns the certificate chain.
   */
  attestationChallenge?: string;
}

export interface GeneratedKey {
  /** EC P-256 public key, SPKI DER, standard base64. */
  publicKey: string;
  hardwareLevel: HardwareLevel;
}

/**
 * Error codes the native side rejects with (`error.code`). The app maps them
 * to user messages; KEY_INVALIDATED means "biometrics changed -> sign in again".
 */
export const DeviceKeyErrorCode = {
  KEY_NOT_FOUND: 'ERR_DEVICE_KEY_NOT_FOUND',
  KEY_INVALIDATED: 'ERR_DEVICE_KEY_INVALIDATED',
  USER_CANCELED: 'ERR_DEVICE_KEY_USER_CANCELED',
  AUTH_FAILED: 'ERR_DEVICE_KEY_AUTH_FAILED',
  AUTH_UNAVAILABLE: 'ERR_DEVICE_KEY_AUTH_UNAVAILABLE',
  HARDWARE_UNAVAILABLE: 'ERR_DEVICE_KEY_HARDWARE_UNAVAILABLE',
  INVALID_INPUT: 'ERR_DEVICE_KEY_INVALID_INPUT',
  FAILED: 'ERR_DEVICE_KEY_FAILED',
} as const;
// Same name for the value and its union type (the usual "const enum" pattern).
// eslint-disable-next-line @typescript-eslint/no-redeclare
export type DeviceKeyErrorCode =
  (typeof DeviceKeyErrorCode)[keyof typeof DeviceKeyErrorCode];

/** Shape of the native module (Swift `DeviceKeyModule` / Kotlin `DeviceKeyModule`). */
export interface DeviceKeyNativeModule {
  generateKey(options: GenerateKeyOptions): Promise<GeneratedKey>;
  /** SPKI DER base64, or null when no key exists. */
  getPublicKey(): Promise<string | null>;
  /**
   * Signs base64-decoded `messageBase64` with ECDSA P-256 / SHA-256 after a
   * biometric/device-credential prompt showing `promptText`.
   * Returns an ASN.1 DER signature, standard base64.
   */
  sign(messageBase64: string, promptText: string): Promise<string>;
  /** true when a key was deleted, false when none existed. */
  deleteKey(): Promise<boolean>;
  /** null when no key exists. */
  getHardwareLevel(): Promise<HardwareLevel | null>;
  /** Android: Keystore attestation chain (base64 DER certs, leaf first). iOS: []. */
  getAttestationChain(): Promise<string[]>;
}
