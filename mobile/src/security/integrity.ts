import { logger } from './logger';
import { appAttestChallenge, playIntegrityRequestHash } from './integrityMessages';

/**
 * Phase 7: app / device integrity evidence sent with POST /devices.
 *
 * The app never decides "rooted or not" itself (client-side root checks are
 * trivially bypassed). It only collects platform-signed evidence; the SERVER
 * verifies it and applies the admin policy (off / monitor / enforce):
 *  - Android: Play Integrity token (requestHash bound to the nonce).
 *    The Keystore key-attestation chain of the device key is collected by
 *    the device-key module (see deviceRegistration.ts).
 *  - iOS: App Attest attestation object + key id (challenge = nonce).
 *
 * Collection is best effort: on any failure we send nothing and the server
 * policy decides (monitor: allowed + audited, enforce: refused).
 */
export interface RegistrationEvidence {
  /** Play Integrity token (Android) or App Attest object, base64 (iOS). */
  attestation?: string;
  /** iOS: App Attest key identifier, base64. */
  appAttestKeyId?: string;
}

export interface IntegrityProvider {
  collect(nonce: string): Promise<RegistrationEvidence>;
}

/** The subset of @expo/app-integrity (pinned 58.0.2) the app uses. */
export interface AppIntegrityModule {
  isSupported: boolean;
  generateKeyAsync(): Promise<string>;
  attestKeyAsync(keyId: string, challenge: string): Promise<string>;
  prepareIntegrityTokenProviderAsync(cloudProjectNumber: string): Promise<void>;
  requestIntegrityCheckAsync(requestHash: string): Promise<string>;
}

export const noIntegrity: IntegrityProvider = { collect: async () => ({}) };

/** Upper bound for collecting evidence: registration must never hang on it. */
export const INTEGRITY_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('integrity timeout')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error('integrity failed'));
      },
    );
  });
}

export function createIntegrityProvider(deps: {
  platform: string;
  module: AppIntegrityModule | null;
  /** Google Cloud project number linked to the app in Play Console. */
  playCloudProjectNumber?: string;
  timeoutMs?: number;
}): IntegrityProvider {
  const { platform, module } = deps;
  const timeoutMs = deps.timeoutMs ?? INTEGRITY_TIMEOUT_MS;
  if (!module || (platform !== 'android' && platform !== 'ios')) return noIntegrity;
  let prepared: Promise<void> | null = null;

  const android = async (nonce: string): Promise<RegistrationEvidence> => {
    const project = deps.playCloudProjectNumber?.trim();
    if (!project) return {}; // Play Integrity not configured for this build.
    prepared ??= module.prepareIntegrityTokenProviderAsync(project).catch((e: unknown) => {
      prepared = null; // allow a retry on the next registration
      throw e;
    });
    await prepared;
    const token = await module.requestIntegrityCheckAsync(playIntegrityRequestHash(nonce));
    return token ? { attestation: token } : {};
  };

  const ios = async (nonce: string): Promise<RegistrationEvidence> => {
    if (!module.isSupported) return {}; // simulator / old device
    // A fresh App Attest key per registration (the key is bound to this
    // registration; Apple rate-limits attestation, registrations are rare).
    const keyId = await module.generateKeyAsync();
    const attestation = await module.attestKeyAsync(keyId, appAttestChallenge(nonce));
    return { attestation, appAttestKeyId: keyId };
  };

  return {
    async collect(nonce) {
      try {
        return await withTimeout(platform === 'android' ? android(nonce) : ios(nonce), timeoutMs);
      } catch (error) {
        // Never log tokens or nonces: only the failure class.
        logger.warn('Integrity evidence unavailable', {
          platform,
          error: error instanceof Error ? error.name : 'unknown',
        });
        return {};
      }
    },
  };
}
