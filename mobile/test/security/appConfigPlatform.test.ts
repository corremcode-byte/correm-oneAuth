/**
 * @jest-environment node
 *
 * Phase 7 platform review (MASVS-PLATFORM / NETWORK / CODE) as executable
 * checks on the Expo config and the dependency list.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExpoConfig } from 'expo/config';
import appConfig, { assertReleaseApiUrl } from '../../app.config';

const ROOT = join(__dirname, '..', '..');

function build(env: Record<string, string> = {}): ExpoConfig {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    return appConfig({ config: {} } as never);
  } finally {
    process.env = saved;
  }
}

describe('Expo config security review', () => {
  it('iOS: ATS on (no arbitrary loads); local networking only outside production', () => {
    const dev = build({ EXPO_PUBLIC_APP_ENV: 'development' });
    expect(dev.ios?.infoPlist?.NSAppTransportSecurity).toEqual({ NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true });
    const prod = build({ EXPO_PUBLIC_APP_ENV: 'production' });
    expect(prod.ios?.infoPlist?.NSAppTransportSecurity).toEqual({ NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: false });
  });

  it('iOS: App Attest entitlement environment', () => {
    expect(build().ios?.entitlements?.['com.apple.developer.devicecheck.appattest-environment']).toBe('development');
    expect(build({ APP_ATTEST_ENV: 'production' }).ios?.entitlements?.['com.apple.developer.devicecheck.appattest-environment']).toBe('production');
    expect(() => build({ APP_ATTEST_ENV: 'prod' })).toThrow('APP_ATTEST_ENV');
  });

  it('Android: no OS cloud backup, no cleartext opt-in, risky permissions blocked', () => {
    const c = build();
    expect(c.android?.allowBackup).toBe(false);
    expect(JSON.stringify(c)).not.toContain('usesCleartextTraffic');
    expect(c.android?.blockedPermissions).toEqual(
      expect.arrayContaining(['android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.RECORD_AUDIO']),
    );
  });

  it('no OTA updates: expo-updates is not a dependency and no updates URL is configured', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies).not.toHaveProperty('expo-updates');
    expect(build().updates).toBeUndefined();
  });

  it('Phase 7 native security packages are pinned to exact versions', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['@expo/app-integrity']).toBe('58.0.2');
    expect(pkg.dependencies['react-native-ssl-public-key-pinning']).toBe('1.2.6');
  });

  it('the .env.example documents every Phase 7 variable (pinning default off)', () => {
    const example = readFileSync(join(ROOT, '.env.example'), 'utf8');
    expect(example).toMatch(/^EXPO_PUBLIC_CERT_PINNING=off$/m);
    for (const name of ['EXPO_PUBLIC_CERT_PINNING_SPKI_SHA256', 'EXPO_PUBLIC_PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER', 'APP_ATTEST_ENV']) {
      expect(example).toContain(`${name}=`);
    }
  });

  it('EAS release builds need an https API URL; dev builds and local config are not affected', () => {
    expect(() => assertReleaseApiUrl({})).not.toThrow();
    expect(() => assertReleaseApiUrl({ EAS_BUILD: 'true', EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_API_BASE_URL: 'http://192.168.1.10:4710' })).not.toThrow();
    expect(() => assertReleaseApiUrl({ EAS_BUILD: 'true', EXPO_PUBLIC_APP_ENV: 'preview' })).toThrow('is not set');
    expect(() => assertReleaseApiUrl({ EAS_BUILD: 'true', EXPO_PUBLIC_APP_ENV: 'preview', EXPO_PUBLIC_API_BASE_URL: 'http://192.168.1.10:4710' })).toThrow('cleartext');
    expect(() => assertReleaseApiUrl({ EAS_BUILD: 'true', EXPO_PUBLIC_APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'https://auth.example.com' })).not.toThrow();
  });

  it('eas.json: preview builds an APK, production an app bundle; no secrets in profiles', () => {
    const eas = JSON.parse(readFileSync(join(ROOT, 'eas.json'), 'utf8')) as {
      build: Record<string, { android?: { buildType?: string }; env?: Record<string, string> }>;
    };
    expect(eas.build.preview!.android!.buildType).toBe('apk');
    expect(eas.build.development!.android!.buildType).toBe('apk');
    expect(eas.build.production!.android!.buildType).toBe('app-bundle');
    const allEnvKeys = Object.values(eas.build).flatMap((p) => Object.keys(p.env ?? {}));
    expect(allEnvKeys.filter((k) => /SECRET|PASSWORD|TOKEN|KEY(?!_ID)/i.test(k) && !k.startsWith('EXPO_PUBLIC_'))).toEqual([]);
  });
});
