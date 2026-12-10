import { Controller, Get, Header } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Env } from '../config/env.schema.js';
import { PoliciesService } from '../policies/policies.service.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';

export interface AppConfigResponse {
  minAppVersion: { android: string; ios: string };
  /** Phase 7 (mobile request): effective attestation policy mode. */
  attestation: { mode: 'off' | 'monitor' | 'enforce' };
  certificatePinning: {
    /** Remote kill-switch: the app enforces the pins only when true. */
    enforce: boolean;
    /** Base64 SHA-256 SPKI hashes (current + backup). */
    pins: string[];
  };
}

/**
 * Phase 7: public bootstrap config for the mobile app (no auth: the app needs
 * it before sign-in, and an outdated app must still be able to read it).
 * Contains no secrets: pins are hashes of public keys.
 */
@ApiTags('app')
@Controller('app')
export class AppConfigController {
  constructor(
    private readonly policies: PoliciesService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Get('config')
  @Header('Cache-Control', 'public, max-age=300')
  @AuthRateLimit('appConfig')
  @ApiOperation({
    summary:
      'Mobile bootstrap config: minimum app versions, attestation mode, TLS pinning switch and pins',
  })
  async get(): Promise<AppConfigResponse> {
    const { minAppVersion, attestationMode } = await this.policies.get();
    return {
      minAppVersion: { android: minAppVersion.android, ios: minAppVersion.ios },
      attestation: { mode: attestationMode },
      certificatePinning: {
        enforce: this.config.get('CERT_PINNING_ENFORCE', { infer: true }),
        pins: [...this.config.get('CERT_PINNING_SPKI_SHA256', { infer: true })],
      },
    };
  }
}
