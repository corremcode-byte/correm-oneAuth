import { existsSync } from 'node:fs';
import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Dynamic Expo config. Identifiers come from the environment (mobile/.env or
 * EAS build profile env) so dev / preview / production builds can install
 * side by side. Placeholders: com.correm.oneauth.dev (final ids: decision
 * pending, they cannot change after the first store release).
 *
 * No secrets here: everything in this file ends up in the app binary.
 */
const IDENTIFIER = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

function identifier(name: string, fallback: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!IDENTIFIER.test(value)) {
    throw new Error(`${name} must look like com.company.app (got "${value}")`);
  }
  return value;
}

/**
 * Phase 4: Firebase config of the Android app (google-services.json) for FCM.
 * Path from GOOGLE_SERVICES_JSON (git-ignored file, or an EAS file secret).
 * Unset = build without FCM (approvals then work by pull only).
 */
function googleServicesFile(): string | undefined {
  const path = process.env.GOOGLE_SERVICES_JSON?.trim();
  if (!path) return undefined;
  if (!existsSync(path)) {
    throw new Error(`GOOGLE_SERVICES_JSON points to a missing file: ${path}`);
  }
  return path;
}

function apnsMode(): 'development' | 'production' {
  const mode = process.env.APP_APNS_MODE?.trim() || 'development';
  if (mode !== 'development' && mode !== 'production') {
    throw new Error(`APP_APNS_MODE must be development or production (got "${mode}")`);
  }
  return mode;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const bundleId = identifier('APP_BUNDLE_ID', 'com.correm.oneauth.dev');
  const androidPackage = identifier(
    'APP_ANDROID_PACKAGE',
    'com.correm.oneauth.dev',
  );
  const scheme = process.env.APP_SCHEME?.trim() || 'oneauth';
  const linkHost = process.env.APP_LINK_HOST?.trim() || '';
  const projectId = process.env.EAS_PROJECT_ID?.trim() || '';
  const googleServices = googleServicesFile();

  return {
    ...config,
    name: process.env.APP_DISPLAY_NAME?.trim() || 'OneAuth Dev',
    slug: 'correm-oneauth',
    version: '0.1.0',
    orientation: 'portrait',
    scheme,
    userInterfaceStyle: 'automatic',
    runtimeVersion: { policy: 'appVersion' },
    ios: {
      bundleIdentifier: bundleId,
      supportsTablet: false,
      // Keychain items must not sync to iCloud / other devices; secure-store
      // uses *_THIS_DEVICE_ONLY accessibility (see src/security/secureStorage.ts).
      infoPlist: {
        NSFaceIDUsageDescription:
          'OneAuth uses Face ID to unlock the app and to protect your device key.',
        NSCameraUsageDescription:
          'OneAuth uses the camera to scan account QR codes.',
        ITSAppUsesNonExemptEncryption: false,
      },
      ...(linkHost ? { associatedDomains: [`applinks:${linkHost}`] } : {}),
      // Phase 4: approval pushes use interruption-level "time-sensitive".
      entitlements: {
        'com.apple.developer.usernotifications.time-sensitive': true,
      },
    },
    android: {
      package: androidPackage,
      ...(googleServices ? { googleServicesFile: googleServices } : {}),
      // OS cloud backup is disabled: OneAuth has its own E2E backup (doc 9.1).
      allowBackup: false,
      permissions: ['android.permission.USE_BIOMETRIC'],
      blockedPermissions: [
        'android.permission.RECORD_AUDIO',
        'android.permission.SYSTEM_ALERT_WINDOW',
        // Expo template defaults; an authenticator never reads/writes shared storage.
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
      ],
      ...(linkHost
        ? {
            intentFilters: [
              {
                action: 'VIEW',
                autoVerify: true,
                data: [
                  { scheme: 'https', host: linkHost, pathPrefix: '/invite' },
                  {
                    scheme: 'https',
                    host: linkHost,
                    pathPrefix: '/reset-password',
                  },
                ],
                category: ['BROWSABLE', 'DEFAULT'],
              },
            ],
          }
        : {}),
    },
    plugins: [
      'expo-router',
      'expo-dev-client',
      'expo-secure-store',
      [
        'expo-local-authentication',
        {
          faceIDPermission:
            'OneAuth uses Face ID to unlock the app and to protect your device key.',
        },
      ],
      [
        'expo-camera',
        {
          cameraPermission: 'OneAuth uses the camera to scan account QR codes.',
          recordAudioAndroid: false,
        },
      ],
      [
        'expo-notifications',
        {
          // Must equal backend ANDROID_APPROVAL_CHANNEL / the app's channel.
          defaultChannel: 'approvals',
          mode: apnsMode(),
        },
      ],
      'expo-splash-screen',
    ],
    experiments: { typedRoutes: true },
    extra: {
      ...(projectId ? { eas: { projectId } } : {}),
      router: {},
    },
  };
};
