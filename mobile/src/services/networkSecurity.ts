import { fetchAppConfig, isBelowMinimum, type AppConfig } from '../security/appConfig';
import { logger } from '../security/logger';
import type { PinningController } from '../security/pinning';
import type { AttestationMode } from '../stores/integrityStore';

/**
 * Phase 7 startup (background, never blocks offline use):
 *  1. install certificate pins (if this build pins);
 *  2. read GET /app/config over that channel;
 *  3. apply the pinning kill-switch / extra pins, force update when this
 *     version is below the minimum (same result as a 426 on any request),
 *     and remember the attestation mode for the integrity banner.
 */
export async function startNetworkSecurity(deps: {
  baseUrl: string;
  appVersion: string;
  platform: string;
  pinning?: PinningController;
  fetch?: typeof fetch;
  onUpdateRequired(): void;
  onAttestationMode(mode: AttestationMode | null): void;
}): Promise<AppConfig | null> {
  if (deps.pinning) await deps.pinning.start();
  if (deps.pinning?.blocksRequests()) return null;
  const config = await fetchAppConfig(deps.baseUrl, {
    fetch: deps.fetch,
    headers: { 'X-App-Version': deps.appVersion, 'X-App-Platform': deps.platform },
  });
  if (!config) {
    logger.info('App config unavailable (offline or old server)');
    return null;
  }
  if (deps.pinning) await deps.pinning.applyRemote(config.certificatePinning);
  if (isBelowMinimum(deps.appVersion, deps.platform, config)) deps.onUpdateRequired();
  deps.onAttestationMode(config.attestation?.mode ?? null);
  return config;
}
