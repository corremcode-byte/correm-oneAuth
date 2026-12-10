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

/** Dynamic read (bundlers inline static `process.env.EXPO_PUBLIC_*` reads). */
function envValue(name: string): string {
  return process.env[name]?.trim() ?? '';
}

/**
 * Phase 7: App Attest environment (entitlement). `production` for store /
 * TestFlight builds, `development` for dev-client builds.
 */
function appAttestEnvironment(): 'development' | 'production' {
  const value = process.env.APP_ATTEST_ENV?.trim() || 'development';
  if (value !== 'development' && value !== 'production') {
    throw new Error(`APP_ATTEST_ENV must be development or production (got "${value}")`);
  }
  return value;
}

/**
 * Release-build guard (EAS cloud builds of the preview / production
 * profiles): the API URL is baked into the JS bundle at build time, and an
 * Android RELEASE build blocks cleartext HTTP. Fail the build early with a
 * clear message instead of shipping an APK that cannot reach the server.
 * Development (debug / dev-client) builds may use a LAN http:// URL.
 * See docs/APK-BUILD.md (Cloudflare Tunnel gives an https URL for testing).
 */
export function assertReleaseApiUrl(env: Record<string, string | undefined> = process.env): void {
  if (env.EAS_BUILD !== 'true') return;
  const appEnv = env.EXPO_PUBLIC_APP_ENV?.trim() || 'development';
  if (appEnv === 'development') return;
  const url = env.EXPO_PUBLIC_API_BASE_URL?.trim() ?? '';
  if (!url) {
    throw new Error(
      `EXPO_PUBLIC_API_BASE_URL is not set for the "${appEnv}" build. Set it as an EAS environment variable (docs/APK-BUILD.md).`,
    );
  }
  if (!url.startsWith('https://')) {
    throw new Error(
      `EXPO_PUBLIC_API_BASE_URL must be https:// for a "${appEnv}" (release) build: Android release builds block cleartext HTTP. Use a Cloudflare Tunnel / VPS https URL (docs/APK-BUILD.md).`,
    );
  }
}

export default ({ config }: ConfigContext): ExpoConfig => {
  assertReleaseApiUrl();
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
        // Phase 7 (MASVS-NETWORK): ATS on — no arbitrary HTTP loads. Local
        // networking is allowed only for development builds (LAN backend).
        NSAppTransportSecurity: {
          NSAllowsArbitraryLoads: false,
          NSAllowsLocalNetworking: envValue('EXPO_PUBLIC_APP_ENV') !== 'production',
        },
      },
      ...(linkHost ? { associatedDomains: [`applinks:${linkHost}`] } : {}),
      // Phase 4: approval pushes use interruption-level "time-sensitive".
      entitlements: {
        'com.apple.developer.usernotifications.time-sensitive': true,
        // Phase 7: App Attest (@expo/app-integrity has no config plugin).
        'com.apple.developer.devicecheck.appattest-environment': appAttestEnvironment(),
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
      // Stitch fonts are loaded at runtime from the bundled @expo-google-fonts
      // assets (src/ui/fonts.ts); the plugin is what `expo install` asks for.
      'expo-font',
    ],
    experiments: { typedRoutes: true },
    extra: {
      ...(projectId ? { eas: { projectId } } : {}),
      router: {},
    },
  };
};
