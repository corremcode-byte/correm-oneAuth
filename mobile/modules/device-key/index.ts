import DeviceKeyModule from './src/DeviceKeyModule';
import type {
  GenerateKeyOptions,
  GeneratedKey,
  HardwareLevel,
} from './src/DeviceKey.types';

export * from './src/DeviceKey.types';

/** Creates the device key pair in secure hardware (replaces an old one). */
export function generateKey(
  options: GenerateKeyOptions = {},
): Promise<GeneratedKey> {
  return DeviceKeyModule.generateKey({
    requireUserAuthentication: options.requireUserAuthentication ?? true,
    invalidateOnBiometricEnrollment:
      options.invalidateOnBiometricEnrollment ?? true,
    ...(options.attestationChallenge
      ? { attestationChallenge: options.attestationChallenge }
      : {}),
  });
}

export function getPublicKey(): Promise<string | null> {
  return DeviceKeyModule.getPublicKey();
}

/** ECDSA P-256/SHA-256 over the base64 message; DER signature in base64. */
export function sign(
  base64Message: string,
  promptText: string,
): Promise<string> {
  return DeviceKeyModule.sign(base64Message, promptText);
}

export function deleteKey(): Promise<boolean> {
  return DeviceKeyModule.deleteKey();
}

export function getHardwareLevel(): Promise<HardwareLevel | null> {
  return DeviceKeyModule.getHardwareLevel();
}

export function getAttestationChain(): Promise<string[]> {
  return DeviceKeyModule.getAttestationChain();
}
