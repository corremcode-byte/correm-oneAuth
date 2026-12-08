import * as SecureStore from 'expo-secure-store';
import type { KeyValueBackend } from './secureStorage';

/** Native: Keychain (iOS) / Keystore-encrypted storage (Android). */
export const secureStoreBackend: KeyValueBackend = SecureStore;
