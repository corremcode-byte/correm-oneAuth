import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  createServer,
  type Http2Server,
  type IncomingHttpHeaders,
} from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeProtectedHeader, importSPKI, jwtVerify } from 'jose';
import {
  APNS_ORIGINS,
  ApnsGateway,
  buildApnsPayload,
  readApnsKey,
} from './apns.gateway.js';

const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});
const KEY_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const PUB_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const PUSH = {
  challengeId: '0190f000-0000-7000-8000-0000000000c1',
  expiresAt: 1_765_190_120_000,
};

interface Seen {
  headers: IncomingHttpHeaders;
  body: string;
}

/** Plain HTTP/2 (h2c) fake APNs server. Replies are consumed in order. */
async function fakeApns(
  replies: {
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
  }[],
) {
  const seen: Seen[] = [];
  const server: Http2Server = createServer();
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (c: string) => (body += c));
    stream.on('end', () => {
      seen.push({ headers, body });
      const reply = replies.shift() ?? {
        status: 200,
        headers: { 'apns-id': 'apns-1' },
      };
      stream.respond({ ':status': reply.status, ...(reply.headers ?? {}) });
      stream.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function gateway(origin: string, now?: () => number) {
  return new ApnsGateway({
    keyId: 'ABC123DEFG',
    teamId: 'TEAM123456',
    privateKeyPem: KEY_PEM,
    bundleId: 'com.correm.oneauth',
    env: 'development',
    origin,
    now,
  });
}

describe('ApnsGateway (token auth over HTTP/2)', () => {
  it('sends POST /3/device/<token> with the documented headers, ES256 provider JWT and time-sensitive alert', async () => {
    const apns = await fakeApns([]);
    const gw = gateway(apns.origin);
    try {
      expect(await gw.send('a1b2c3', PUSH)).toEqual({
        kind: 'ok',
        providerMessageId: 'apns-1',
      });
      const req = apns.seen[0];
      expect(req?.headers[':method']).toBe('POST');
      expect(req?.headers[':path']).toBe('/3/device/a1b2c3');
      expect(req?.headers['apns-topic']).toBe('com.correm.oneauth');
      expect(req?.headers['apns-push-type']).toBe('alert');
      expect(req?.headers['apns-priority']).toBe('10');
      expect(req?.headers['apns-expiration']).toBe('1765190120');
      const auth = String(req?.headers.authorization);
      expect(auth.startsWith('bearer ')).toBe(true);
      const jwt = auth.slice(7);
      expect(decodeProtectedHeader(jwt)).toEqual({
        alg: 'ES256',
        kid: 'ABC123DEFG',
      });
      const { payload } = await jwtVerify(
        jwt,
        await importSPKI(PUB_PEM, 'ES256'),
        { issuer: 'TEAM123456' },
      );
      expect(typeof payload.iat).toBe('number');
      expect(JSON.parse(req?.body ?? '{}')).toEqual({
        aps: {
          alert: { title: 'OneAuth', body: 'Approve sign-in request' },
          sound: 'default',
          'interruption-level': 'time-sensitive',
        },
        kind: 'approval',
        challengeId: PUSH.challengeId,
      });
    } finally {
      await gw.close();
      await apns.close();
    }
  });

  it('reuses the provider token for 40 min, then refreshes it (Apple: 20-60 min)', async () => {
    const apns = await fakeApns([]);
    let now = Date.now();
    const gw = gateway(apns.origin, () => now);
    try {
      await gw.send('t', PUSH);
      await gw.send('t', PUSH);
      expect(apns.seen[0]?.headers.authorization).toBe(
        apns.seen[1]?.headers.authorization,
      );
      now += 41 * 60_000;
      await gw.send('t', PUSH);
      expect(apns.seen[2]?.headers.authorization).not.toBe(
        apns.seen[0]?.headers.authorization,
      );
    } finally {
      await gw.close();
      await apns.close();
    }
  });

  it.each([
    [410, 'Unregistered'],
    [400, 'BadDeviceToken'],
    [400, 'DeviceTokenNotForTopic'],
  ])('%s %s -> invalid_token (cleanup)', async (status, reason) => {
    const apns = await fakeApns([{ status, body: { reason } }]);
    const gw = gateway(apns.origin);
    try {
      expect(await gw.send('t', PUSH)).toEqual({
        kind: 'invalid_token',
        reason,
      });
    } finally {
      await gw.close();
      await apns.close();
    }
  });

  it('403 ExpiredProviderToken -> retryable and a new JWT is signed next time', async () => {
    const apns = await fakeApns([
      { status: 403, body: { reason: 'ExpiredProviderToken' } },
    ]);
    const gw = gateway(apns.origin);
    try {
      expect(await gw.send('t', PUSH)).toEqual({
        kind: 'retryable',
        reason: 'ExpiredProviderToken',
      });
      await new Promise((r) => setTimeout(r, 1100)); // new iat second -> different JWT
      await gw.send('t', PUSH);
      expect(apns.seen[1]?.headers.authorization).not.toBe(
        apns.seen[0]?.headers.authorization,
      );
    } finally {
      await gw.close();
      await apns.close();
    }
  });

  it.each([
    [429, 'TooManyRequests', { 'retry-after': '30' }, 30],
    [500, 'InternalServerError', {}, undefined],
    [503, 'ServiceUnavailable', {}, undefined],
  ])('%s %s -> retryable', async (status, reason, headers, retryAfter) => {
    const apns = await fakeApns([{ status, body: { reason }, headers }]);
    const gw = gateway(apns.origin);
    try {
      expect(await gw.send('t', PUSH)).toEqual({
        kind: 'retryable',
        reason,
        retryAfterSeconds: retryAfter,
      });
    } finally {
      await gw.close();
      await apns.close();
    }
  });

  it.each([
    [403, { reason: 'InvalidProviderToken' }, 'InvalidProviderToken'],
    [413, { reason: 'PayloadTooLarge' }, 'PayloadTooLarge'],
    [400, undefined, 'HTTP_400'],
  ])('%s -> fatal %s', async (status, body, reason) => {
    const apns = await fakeApns([{ status, body }]);
    const gw = gateway(apns.origin);
    try {
      expect(await gw.send('t', PUSH)).toEqual({ kind: 'fatal', reason });
    } finally {
      await gw.close();
      await apns.close();
    }
  });

  it('server unreachable -> retryable (network)', async () => {
    const gw = gateway('http://127.0.0.1:1');
    const result = await gw.send('t', PUSH);
    expect(result.kind).toBe('retryable');
    await gw.close();
  });

  it('broken key -> fatal (never retried)', async () => {
    const gw = new ApnsGateway({
      keyId: 'k',
      teamId: 't',
      privateKeyPem:
        '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
      bundleId: 'b',
      env: 'production',
      origin: 'http://127.0.0.1:1',
    });
    expect(await gw.send('t', PUSH)).toEqual({
      kind: 'fatal',
      reason: 'provider_token_signing_failed',
    });
  });

  it('uses the documented Apple hosts', () => {
    expect(APNS_ORIGINS).toEqual({
      production: 'https://api.push.apple.com',
      development: 'https://api.sandbox.push.apple.com',
    });
  });

  it('payload has only the challenge id + generic text', () => {
    expect(JSON.stringify(buildApnsPayload(PUSH))).not.toMatch(
      /email|number|location|"ip"|user/i,
    );
  });
});

describe('readApnsKey', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oneauth-apns-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a .p8 key; rejects missing / non-key files', () => {
    const good = join(dir, 'AuthKey.p8');
    writeFileSync(good, KEY_PEM);
    expect(readApnsKey(good)).toBe(KEY_PEM);
    expect(() => readApnsKey(join(dir, 'missing.p8'))).toThrow(
      'cannot be read',
    );
    const bad = join(dir, 'bad.p8');
    writeFileSync(bad, 'hello');
    expect(() => readApnsKey(bad)).toThrow('not a .p8 key');
  });
});
