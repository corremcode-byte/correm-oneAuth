import * as DeviceKey from '../../modules/device-key';
import type { DeviceKeyProvider } from '../features/auth/deviceRegistration';
import { toDeviceKeyError } from './deviceKeyErrors';

/**
 * DeviceKeyProvider backed by the native `device-key` module (Secure Enclave /
 * Android Keystore). Every native rejection is mapped to a DeviceKeyError so
 * the UI can react (invalidated -> sign in again, canceled -> stay, …).
 */
export const nativeDeviceKey: DeviceKeyProvider = {
  async generateKey(options) {
    try {
      return await DeviceKey.generateKey({
        requireUserAuthentication: true,
        invalidateOnBiometricEnrollment: true,
        // Phase 7 (Android): Keystore key attestation bound to the nonce.
        ...(options?.attestationChallenge ? { attestationChallenge: options.attestationChallenge } : {}),
      });
    } catch (error) {
      throw toDeviceKeyError(error);
    }
  },
  async getPublicKey() {
    try {
      return await DeviceKey.getPublicKey();
    } catch (error) {
      throw toDeviceKeyError(error);
    }
  },
  async sign(base64Message, promptText) {
    try {
      return await DeviceKey.sign(base64Message, promptText);
    } catch (error) {
      throw toDeviceKeyError(error);
    }
  },
  async deleteKey() {
    try {
      await DeviceKey.deleteKey();
    } catch (error) {
      throw toDeviceKeyError(error);
    }
  },
  async getAttestationChain() {
    try {
      return await DeviceKey.getAttestationChain();
    } catch (error) {
      throw toDeviceKeyError(error);
    }
  },
  async getHardwareLevel() {
    try {
      return await DeviceKey.getHardwareLevel();
    } catch (error) {
      throw toDeviceKeyError(error);
    }
  },
};
