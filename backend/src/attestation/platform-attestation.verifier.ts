import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import type {
  AttestationInput,
  AttestationOutcome,
  AttestationReport,
  AttestationVerifier,
} from '../devices/attestation.js';
import { loadServiceAccount } from '../push/fcm.gateway.js';
import { verifyAndroidKeyAttestation } from './android-key-attestation.js';
import {
  AttestationStatusList,
  type RevocationCheck,
} from './attestation-status-list.js';
import { type AppAttestEnv, verifyAppAttestation } from './app-attest.js';
import {
  appAttestClientDataHash,
  keyAttestationChallenge,
} from './integrity-messages.js';
import {
  evaluatePlayIntegrityVerdict,
  PlayIntegrityClient,
  PlayIntegrityHttpError,
} from './play-integrity.js';

type CheckStatus = 'passed' | 'failed' | 'unverified';
interface CheckResult {
  status: CheckStatus;
  reasons: string[];
  details?: Record<string, unknown>;
}

/** Combines several checks: any failure fails, then any unverified, else passed. */
export function combineChecks(checks: CheckResult[]): AttestationOutcome {
  if (checks.some((c) => c.status === 'failed')) return 'failed';
  if (checks.some((c) => c.status === 'unverified')) return 'unverified';
  return 'passed';
}

/** Decodes a Play Integrity token (injectable for tests). */
export interface PlayIntegrityDecoder {
  decode(token: string): Promise<unknown>;
}

export interface PlatformAttestationDeps {
  playIntegrity?: { packageName: string; decoder: PlayIntegrityDecoder } | null;
  appAttest?: { teamId: string; bundleId: string; env: AppAttestEnv } | null;
  now?: () => Date;
  /** Final phase: Android attestation revocation status list (null = not checked). */
  revocation?: Pick<AttestationStatusList, 'checkChain'> | null;
  /** Tests: other trust anchors. */
  googleRoots?: Parameters<typeof verifyAndroidKeyAttestation>[0]['roots'];
  appleRoots?: Parameters<typeof verifyAppAttestation>[0]['roots'];
}

/**
 * Phase 7 attestation verifier (doc 9.5): replaces the Phase 1 stub.
 * - Android: Play Integrity verdict (Google decodes the token) AND Android
 *   Keystore key attestation chain (pinned Google roots, verified locally).
 * - iOS: App Attest attestation object (pinned Apple root, verified locally).
 * Missing configuration or missing client evidence -> 'unverified' with a
 * reason (never a crash). DevicesService applies the policy mode.
 */
export class PlatformAttestationCore implements AttestationVerifier {
  constructor(private readonly deps: PlatformAttestationDeps) {}

  async verify(input: AttestationInput): Promise<AttestationOutcome> {
    return (await this.verifyDetailed(input)).outcome;
  }

  async verifyDetailed(input: AttestationInput): Promise<AttestationReport> {
    if (input.mode === 'off')
      return { outcome: 'not_checked', reasons: [], checks: {} };
    if (input.platform === 'android') {
      const integrity = await this.playIntegrity(input);
      const key = await this.keyAttestation(input);
      return {
        outcome: combineChecks([integrity, key]),
        reasons: [...integrity.reasons, ...key.reasons],
        checks: { playIntegrity: integrity, keyAttestation: key },
      };
    }
    const appAttest = this.appAttest(input);
    return {
      outcome: combineChecks([appAttest.check]),
      reasons: appAttest.check.reasons,
      checks: { appAttest: appAttest.check },
      ...(appAttest.publicKey
        ? { appAttestPublicKey: appAttest.publicKey }
        : {}),
    };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async playIntegrity(input: AttestationInput): Promise<CheckResult> {
    const config = this.deps.playIntegrity;
    if (!config)
      return {
        status: 'unverified',
        reasons: ['play_integrity_not_configured'],
      };
    if (!input.attestation)
      return {
        status: 'unverified',
        reasons: ['play_integrity_token_missing'],
      };
    let payload: unknown;
    try {
      payload = await config.decoder.decode(input.attestation);
    } catch (error) {
      if (error instanceof PlayIntegrityHttpError && error.invalidToken) {
        return { status: 'failed', reasons: ['play_integrity_token_invalid'] };
      }
      return { status: 'unverified', reasons: ['play_integrity_unavailable'] };
    }
    const verdict = evaluatePlayIntegrityVerdict(
      payload as Parameters<typeof evaluatePlayIntegrityVerdict>[0],
      {
        packageName: config.packageName,
        nonce: input.nonce,
        now: this.now().getTime(),
      },
    );
    return {
      status: verdict.ok ? 'passed' : 'failed',
      reasons: verdict.reasons.map((r) => `play_integrity:${r}`),
      details: {
        deviceVerdicts: verdict.deviceVerdicts,
        appVerdict: verdict.appVerdict ?? null,
      },
    };
  }

  private async keyAttestation(input: AttestationInput): Promise<CheckResult> {
    const base = this.keyAttestationChain(input);
    const revocation = this.deps.revocation;
    if (base.status !== 'passed' || !revocation || !input.keyAttestationChain)
      return base;
    let check: RevocationCheck;
    try {
      check = await revocation.checkChain(input.keyAttestationChain);
    } catch {
      check = { state: 'unavailable' };
    }
    const details = { ...base.details, revocation: check.state };
    if (check.state === 'revoked') {
      return {
        status: 'failed',
        reasons: [...base.reasons, 'key_attestation:certificate_revoked'],
        details,
      };
    }
    if (check.state === 'unavailable') {
      // Monitor: fail open (audited); enforce: fail closed.
      return input.mode === 'enforce'
        ? {
            status: 'failed',
            reasons: [...base.reasons, 'key_attestation:revocation_unavailable'],
            details,
          }
        : {
            status: 'passed',
            reasons: [...base.reasons, 'key_attestation:revocation_unchecked'],
            details,
          };
    }
    return {
      ...base,
      reasons: check.stale
        ? [...base.reasons, 'key_attestation:revocation_list_stale']
        : base.reasons,
      details,
    };
  }

  private keyAttestationChain(input: AttestationInput): CheckResult {
    if (!input.keyAttestationChain || input.keyAttestationChain.length === 0) {
      return { status: 'unverified', reasons: ['key_attestation_missing'] };
    }
    if (!input.publicKeySpki || !input.keyHardwareLevel) {
      return {
        status: 'unverified',
        reasons: ['key_attestation_context_missing'],
      };
    }
    const result = verifyAndroidKeyAttestation({
      chain: input.keyAttestationChain,
      challenge: keyAttestationChallenge(input.nonce),
      claimedLevel: input.keyHardwareLevel,
      publicKeySpki: input.publicKeySpki,
      now: this.now(),
      ...(this.deps.googleRoots ? { roots: this.deps.googleRoots } : {}),
    });
    return {
      status: result.ok ? 'passed' : 'failed',
      reasons: result.reasons.map((r) => `key_attestation:${r}`),
      details: {
        securityLevel: result.securityLevel ?? null,
        keyMintSecurityLevel: result.keyMintSecurityLevel ?? null,
        verifiedBootState: result.verifiedBootState ?? null,
        deviceLocked: result.deviceLocked ?? null,
      },
    };
  }

  private appAttest(input: AttestationInput): {
    check: CheckResult;
    publicKey?: string;
  } {
    const config = this.deps.appAttest;
    if (!config)
      return {
        check: { status: 'unverified', reasons: ['app_attest_not_configured'] },
      };
    if (!input.attestation || !input.appAttestKeyId) {
      return {
        check: { status: 'unverified', reasons: ['app_attest_missing'] },
      };
    }
    const result = verifyAppAttestation({
      attestation: input.attestation,
      keyId: input.appAttestKeyId,
      clientDataHash: appAttestClientDataHash(input.nonce),
      teamId: config.teamId,
      bundleId: config.bundleId,
      env: config.env,
      now: this.now(),
      ...(this.deps.appleRoots ? { roots: this.deps.appleRoots } : {}),
    });
    return {
      check: {
        status: result.ok ? 'passed' : 'failed',
        reasons: result.reasons.map((r) => `app_attest:${r}`),
      },
      ...(result.ok && result.publicKeySpki
        ? { publicKey: result.publicKeySpki }
        : {}),
    };
  }
}

/** Nest provider: reads the env once, builds the Play Integrity client lazily. */
@Injectable()
export class PlatformAttestationVerifier extends PlatformAttestationCore {
  constructor(config: ConfigService<Env, true>) {
    super(PlatformAttestationVerifier.depsFromConfig(config));
  }

  static depsFromConfig(
    config: ConfigService<Env, true>,
    logger = new Logger('Attestation'),
  ): PlatformAttestationDeps {
    const deps: PlatformAttestationDeps = {};
    const packageName = config.get('PLAY_INTEGRITY_PACKAGE_NAME', {
      infer: true,
    });
    const saPath = config.get('PLAY_INTEGRITY_SERVICE_ACCOUNT_PATH', {
      infer: true,
    });
    if (packageName && saPath) {
      try {
        const client = new PlayIntegrityClient({
          packageName,
          serviceAccount: loadServiceAccount(saPath),
        });
        deps.playIntegrity = { packageName, decoder: client };
        logger.log('Play Integrity verification configured');
      } catch {
        // The message never contains key material (loadServiceAccount guarantees it).
        logger.error(
          'Play Integrity disabled: the service-account file is unreadable or invalid',
        );
      }
    } else {
      logger.warn(
        'Play Integrity is not configured: Android attestation results are "unverified"',
      );
    }
    const statusUrl = config.get('ATTESTATION_STATUS_URL', { infer: true });
    deps.revocation =
      statusUrl && statusUrl !== 'off'
        ? new AttestationStatusList({ url: statusUrl })
        : null;
    const teamId = config.get('APP_ATTEST_TEAM_ID', { infer: true });
    const bundleId = config.get('APP_ATTEST_BUNDLE_ID', { infer: true });
    const env = config.get('APP_ATTEST_ENV', { infer: true });
    if (teamId && bundleId && env) {
      deps.appAttest = { teamId, bundleId, env };
    } else {
      logger.warn(
        'App Attest is not configured: iOS attestation results are "unverified"',
      );
    }
    return deps;
  }
}
