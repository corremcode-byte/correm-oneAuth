import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pushJobOptions } from '../notifications/queues.js';
import { createPushGateways } from './push.gateways.js';
import { PushService } from './push.service.js';
import { parseRetryAfter } from './push.types.js';

function config(values: Record<string, unknown>) {
  return { get: vi.fn((k: string) => values[k]) } as never;
}

describe('PushService', () => {
  function setup(addBulk = vi.fn().mockResolvedValue([])) {
    const queue = { addBulk, on: vi.fn() };
    const service = new PushService(
      queue as never,
      config({ PUSH_MAX_ATTEMPTS: 4, PUSH_RETRY_BASE_DELAY_MS: 2000 }),
    );
    return { service, queue };
  }

  it('queues one job per device with ids only, retry/backoff options and a dedupe job id', async () => {
    const s = setup();
    expect(await s.service.enqueueApproval('c1', 'u1', ['d1', 'd2'])).toBe(2);
    expect(s.queue.addBulk).toHaveBeenCalledWith([
      {
        name: 'approval',
        data: { challengeId: 'c1', userId: 'u1', deviceId: 'd1' },
        opts: { ...pushJobOptions(4, 2000), jobId: 'c1_d1' },
      },
      {
        name: 'approval',
        data: { challengeId: 'c1', userId: 'u1', deviceId: 'd2' },
        opts: { ...pushJobOptions(4, 2000), jobId: 'c1_d2' },
      },
    ]);
  });

  it('no devices with a token -> nothing queued', async () => {
    const s = setup();
    expect(await s.service.enqueueApproval('c1', 'u1', [])).toBe(0);
    expect(s.queue.addBulk).not.toHaveBeenCalled();
  });

  it('queue down -> 0 (pull fallback), never throws', async () => {
    const s = setup(
      vi.fn().mockRejectedValue(new Error('Connection is closed')),
    );
    expect(await s.service.enqueueApproval('c1', 'u1', ['d1'])).toBe(0);
  });

  it('queue hangs -> gives up after the enqueue timeout', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(vi.fn(() => new Promise(() => undefined)));
      const pending = s.service.enqueueApproval('c1', 'u1', ['d1']);
      await vi.advanceTimersByTimeAsync(3_001);
      expect(await pending).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('push job options: exponential backoff, bounded retention', () => {
    expect(pushJobOptions(4, 2000)).toEqual({
      attempts: 4,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 86_400 },
    });
  });
});

describe('createPushGateways', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oneauth-gw-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

  it('nothing configured -> no gateways (pull only), warnings logged', () => {
    expect(createPushGateways(config({}), logger as never)).toEqual({});
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('valid FCM + APNs config -> both gateways', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const sa = join(dir, 'sa.json');
    writeFileSync(
      sa,
      JSON.stringify({
        client_email: 'a@b.iam.gserviceaccount.com',
        private_key: rsa,
      }),
    );
    const p8 = join(dir, 'k.p8');
    writeFileSync(p8, ec);
    const gateways = createPushGateways(
      config({
        FCM_PROJECT_ID: 'p',
        FCM_SERVICE_ACCOUNT_PATH: sa,
        APNS_KEY_ID: 'k',
        APNS_TEAM_ID: 't',
        APNS_KEY_PATH: p8,
        APNS_BUNDLE_ID: 'com.correm.oneauth',
        APNS_ENV: 'development',
      }),
      logger as never,
    );
    expect(gateways.fcm?.provider).toBe('fcm');
    expect(gateways.apns?.provider).toBe('apns');
  });

  it('unreadable credential files -> provider disabled with an error log (no crash)', () => {
    logger.error.mockClear();
    const gateways = createPushGateways(
      config({
        FCM_PROJECT_ID: 'p',
        FCM_SERVICE_ACCOUNT_PATH: join(dir, 'missing.json'),
        APNS_KEY_ID: 'k',
        APNS_TEAM_ID: 't',
        APNS_KEY_PATH: join(dir, 'missing.p8'),
        APNS_BUNDLE_ID: 'b',
        APNS_ENV: 'production',
      }),
      logger as never,
    );
    expect(gateways).toEqual({});
    expect(logger.error).toHaveBeenCalledTimes(2);
  });
});

describe('parseRetryAfter', () => {
  it('seconds, HTTP date, garbage, missing', () => {
    expect(parseRetryAfter('12')).toBe(12);
    expect(
      parseRetryAfter(new Date(10_000 + 5_000).toUTCString(), 10_000),
    ).toBe(5);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
  });
});
