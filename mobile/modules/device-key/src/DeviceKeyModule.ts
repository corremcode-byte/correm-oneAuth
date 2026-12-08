import { requireNativeModule } from 'expo-modules-core';
import type { DeviceKeyNativeModule } from './DeviceKey.types';

/**
 * Native module registered as `DeviceKey` (Swift: Name("DeviceKey"),
 * Kotlin: Name("DeviceKey")). Throws at call time if the app was built
 * without it (e.g. Expo Go) — OneAuth requires a development build.
 */
export default requireNativeModule<DeviceKeyNativeModule>('DeviceKey');
