import { DeviceKeyErrorCode, type DeviceKeyNativeModule } from './DeviceKey.types';

/**
 * WEB PREVIEW stub: there is no hardware key in a browser. Every key
 * operation rejects with HARDWARE_UNAVAILABLE, so signing in / registering
 * a device is impossible on web (local mode only). Exists so importing the
 * module does not crash the web bundle.
 */
function unavailable(): Promise<never> {
  return Promise.reject(
    Object.assign(new Error('Device key is not available in the web preview'), {
      code: DeviceKeyErrorCode.HARDWARE_UNAVAILABLE,
    }),
  );
}

const DeviceKeyWebModule: DeviceKeyNativeModule = {
  generateKey: unavailable,
  getPublicKey: async () => null,
  sign: unavailable,
  deleteKey: async () => false,
  getHardwareLevel: async () => null,
  getAttestationChain: async () => [],
};

export default DeviceKeyWebModule;
