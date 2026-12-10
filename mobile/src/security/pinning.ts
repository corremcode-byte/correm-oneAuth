import type { CertificatePinning } from '../api/client';
import { logger } from './logger';

/**
 * Phase 7: TLS public-key pinning (react-native-ssl-public-key-pinning,
 * pinned 1.2.6: OkHttp CertificatePinner on Android, TrustKit on iOS; it
 * pins the `fetch` used by the ApiClient).
 *
 * Decision (docs/SECURITY-REVIEW.md, MASVS-NETWORK):
 *  - Build flag EXPO_PUBLIC_CERT_PINNING=on + >= 2 SPKI SHA-256 pins
 *    (current key + BACKUP key) in EXPO_PUBLIC_CERT_PINNING_SPKI_SHA256.
 *    Default OFF (dev / LAN http backends, web preview, Expo Go).
 *  - Pins are applied BEFORE the first request, so GET /app/config is read
 *    over the pinned channel. Only that authenticated config can switch
 *    pinning off (remote kill-switch `certificatePinning.enforce=false`)
 *    or add pins (rotation: server publishes the next key's pin first).
 *    A MITM cannot flip the switch: its TLS handshake already fails.
 *  - Bad pins in a build = the app cannot reach the API: hence the backup
 *    pin and the LIVE-TEST item "pinning on a device".
 */
export interface PinningNative {
  isSslPinningAvailable(): boolean;
  initializeSslPinning(options: Record<string, { includeSubdomains?: boolean; publicKeyHashes: string[] }>): Promise<void>;
  disableSslPinning(): Promise<void>;
  addSslPinningErrorListener(cb: (e: { serverHostname: string }) => void): { remove(): void };
}

export interface PinningConfig {
  enabled: boolean;
  host: string;
  pins: string[];
  /** Why the build config was rejected (pinning then stays off). */
  problem?: string;
}

/** Base64 of a 32-byte SHA-256 digest. */
const PIN = /^[A-Za-z0-9+/]{43}=$/;
export const MIN_PINS = 2;

export function parsePinningConfig(raw: { flag?: string; pins?: string; apiBaseUrl: string }): PinningConfig {
  const enabled = (raw.flag ?? '').trim().toLowerCase() === 'on';
  let host = '';
  let https = false;
  try {
    const url = new URL(raw.apiBaseUrl);
    host = url.hostname;
    https = url.protocol === 'https:';
  } catch {
    // invalid URL: env.ts reports it
  }
  const pins = [...new Set((raw.pins ?? '').split(',').map((p) => p.trim()).filter(Boolean))];
  if (!enabled) return { enabled: false, host, pins };
  const problem = !https
    ? 'pinning needs an https API URL'
    : pins.some((p) => !PIN.test(p))
      ? 'each pin must be a base64 SHA-256 SPKI hash'
      : pins.length < MIN_PINS
        ? `at least ${MIN_PINS} pins are required (current + backup)`
        : undefined;
  return problem ? { enabled: false, host, pins: [], problem } : { enabled: true, host, pins };
}

export type PinningState = 'off' | 'pinned' | 'killed' | 'unavailable';

export class PinningController implements CertificatePinning {
  private state: PinningState = 'off';
  private pins: string[] = [];
  private errorSub: { remove(): void } | null = null;
  private starting: Promise<PinningState> | null = null;

  constructor(
    private readonly native: PinningNative | null,
    private readonly config: PinningConfig,
  ) {}

  getState(): PinningState {
    return this.state;
  }

  getPins(): string[] {
    return [...this.pins];
  }

  /**
   * Call at startup; idempotent. The ApiClient hook also awaits it, so no
   * request can leave before the pins are installed.
   */
  start(): Promise<PinningState> {
    this.starting ??= this.doStart().catch((error: unknown) => {
      // Fail CLOSED: pinning was requested but could not be installed.
      logger.error('Certificate pinning failed to start', { error: error instanceof Error ? error.name : 'unknown' });
      this.state = 'unavailable';
      return this.state;
    });
    return this.starting;
  }

  /** true when this build asked for pinning but it is not active (requests are refused). */
  blocksRequests(): boolean {
    return this.config.enabled && this.state === 'unavailable';
  }

  private async doStart(): Promise<PinningState> {
    if (this.config.problem) logger.warn('Certificate pinning config rejected', { problem: this.config.problem });
    if (!this.config.enabled) return this.state;
    if (!this.native?.isSslPinningAvailable()) {
      // Expo Go / web: the native module is missing.
      this.state = 'unavailable';
      logger.warn('Certificate pinning unavailable in this build');
      return this.state;
    }
    await this.apply(this.config.pins);
    this.errorSub ??= this.native.addSslPinningErrorListener((e) => {
      // Hostname only: never certificates or URLs with paths.
      logger.warn('Certificate pinning blocked a connection', { host: e.serverHostname });
    });
    return this.state;
  }

  /**
   * Remote config (read over the pinned channel): enforce=false is the
   * kill-switch; extra valid pins are added for key rotation.
   */
  async applyRemote(remote: { enforce: boolean; pins: string[] }): Promise<PinningState> {
    if (!this.native || (this.state !== 'pinned' && this.state !== 'killed')) return this.state;
    if (!remote.enforce) {
      if (this.state === 'pinned') {
        await this.native.disableSslPinning();
        this.state = 'killed';
        logger.warn('Certificate pinning switched off by remote config');
      }
      return this.state;
    }
    const merged = [...new Set([...this.config.pins, ...remote.pins.filter((p) => PIN.test(p))])];
    if (this.state === 'killed' || merged.length !== this.pins.length) await this.apply(merged);
    return this.state;
  }

  /**
   * ApiClient hook: waits for start(); while pinned only https to the pinned
   * host is allowed; a pinning build whose pinning failed refuses requests.
   */
  async assertAllowed(url: string): Promise<void> {
    if (!this.config.enabled) return;
    await this.start();
    if (this.blocksRequests()) throw new Error('Blocked: certificate pinning is not available');
    if (this.state !== 'pinned') return;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('Blocked: invalid URL');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== this.config.host) {
      throw new Error('Blocked: host is not pinned');
    }
  }

  private async apply(pins: string[]): Promise<void> {
    await this.native!.initializeSslPinning({
      [this.config.host]: { includeSubdomains: false, publicKeyHashes: pins },
    });
    this.pins = pins;
    this.state = 'pinned';
  }
}
