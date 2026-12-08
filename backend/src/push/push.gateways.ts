import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { ApnsGateway, readApnsKey } from './apns.gateway.js';
import { FcmGateway, loadServiceAccount } from './fcm.gateway.js';
import type { PushGateway, PushProviderName } from './push.types.js';

export const PUSH_GATEWAYS = Symbol('PUSH_GATEWAYS');
export type PushGateways = Partial<Record<PushProviderName, PushGateway>>;

/**
 * Builds the configured gateways. A provider that is not configured (or whose
 * credential file is unreadable) is left out: its pushes fail as "fatal" and
 * the phone still sees the request through the pull fallback.
 */
export function createPushGateways(
  config: ConfigService<Env, true>,
  logger = new Logger('PushGateways'),
): PushGateways {
  const gateways: PushGateways = {};
  const projectId = config.get('FCM_PROJECT_ID', { infer: true });
  const saPath = config.get('FCM_SERVICE_ACCOUNT_PATH', { infer: true });
  if (projectId && saPath) {
    try {
      gateways.fcm = new FcmGateway({
        projectId,
        serviceAccount: loadServiceAccount(saPath),
      });
      logger.log('FCM push gateway configured');
    } catch (error) {
      logger.error(
        `FCM push gateway disabled: ${error instanceof Error ? error.message : 'error'}`,
      );
    }
  } else {
    logger.warn(
      'FCM is not configured: Android approvals work by pull only (open the app).',
    );
  }

  const keyId = config.get('APNS_KEY_ID', { infer: true });
  const teamId = config.get('APNS_TEAM_ID', { infer: true });
  const keyPath = config.get('APNS_KEY_PATH', { infer: true });
  const bundleId = config.get('APNS_BUNDLE_ID', { infer: true });
  const env = config.get('APNS_ENV', { infer: true });
  if (keyId && teamId && keyPath && bundleId && env) {
    try {
      gateways.apns = new ApnsGateway({
        keyId,
        teamId,
        bundleId,
        env,
        privateKeyPem: readApnsKey(keyPath),
      });
      logger.log(`APNs push gateway configured (${env})`);
    } catch (error) {
      logger.error(
        `APNs push gateway disabled: ${error instanceof Error ? error.message : 'error'}`,
      );
    }
  } else {
    logger.warn(
      'APNs is not configured: iOS approvals work by pull only (open the app).',
    );
  }
  return gateways;
}
