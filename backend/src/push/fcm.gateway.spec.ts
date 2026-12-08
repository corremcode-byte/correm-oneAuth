import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeJwt, decodeProtectedHeader, importSPKI, jwtVerify } from 'jose';
import {
  buildFcmMessage,
  FCM_SCOPE,
  fcmErrorCode,
  FcmGateway,
  loadServiceAccount,
  type ServiceAccount,
} from './fcm.gateway.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const PRIVATE_PEM = privateKey
  .export({ type: 'pkcs8', format: 'pem' })
  .toString();
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const SA: ServiceAccount = {
  type: 'service_account',
  project_id: 'oneauth-test',
  client_email: 'push@oneauth-test.iam.gserviceaccount.com',
  private_key: PRIVATE_PEM,
  private_key_id: 'kid-1',
};
const PUSH = {
  challengeId: '0190f000-0000-7000-8000-0000000000c1',
  expiresAt: Date.now() + 120_000,
};

interface Recorded {
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}

/** Fake Google OAuth + FCM endpoints. `sendReplies` are consumed in order. */
async function fakeGoogle(
  sendReplies: {
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
  }[],
) {
  const tokenRequests: Recorded[] = [];
  const sendRequests: Recorded[] = [];
  let tokenCount = 0;
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const rec = { path: req.url ?? '', headers: req.headers, body };
      if (req.url === '/token') {
        tokenRequests.push(rec);
        tokenCount += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: `at-${tokenCount}`,
            token_type: 'Bearer',
            expires_in: 3600,
          }),
        );
        return;
      }
      sendRequests.push(rec);
      const reply = sendReplies.shift() ?? {
        status: 200,
        body: { name: 'projects/p/messages/1' },
      };
      res.writeHead(reply.status, {
        'content-type': 'application/json',
        ...(reply.headers ?? {}),
      });
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    tokenRequests,
    sendRequests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function gateway(base: string, now?: () => number) {
  return new FcmGateway({
    projectId: 'oneauth-test',
    serviceAccount: SA,
    baseUrl: base,
    tokenUri: `${base}/token`,
    now,
  });
}

describe('FcmGateway', () => {
  it('gets an OAuth token with a signed RS256 JWT (jwt-bearer grant) and sends the v1 message', async () => {
    const g = await fakeGoogle([]);
    try {
      const result = await gateway(g.base).send('device-token-123', PUSH);
      expect(result).toEqual({
        kind: 'ok',
        providerMessageId: 'projects/p/messages/1',
      });

      const form = new URLSearchParams(g.tokenRequests[0]?.body);
      expect(g.tokenRequests[0]?.headers['content-type']).toBe(
        'application/x-www-form-urlencoded',
      );
      expect(form.get('grant_type')).toBe(
        'urn:ietf:params:oauth:grant-type:jwt-bearer',
      );
      const assertion = form.get('assertion') ?? '';
      expect(decodeProtectedHeader(assertion)).toEqual({
        alg: 'RS256',
        typ: 'JWT',
        kid: 'kid-1',
      });
      const { payload } = await jwtVerify(
        assertion,
        await importSPKI(PUBLIC_PEM, 'RS256'),
        {
          issuer: SA.client_email,
          audience: `${g.base}/token`,
        },
      );
      expect(payload.scope).toBe(FCM_SCOPE);
      expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(3600);

      const send = g.sendRequests[0];
      expect(send?.path).toBe('/v1/projects/oneauth-test/messages:send');
      expect(send?.headers.authorization).toBe('Bearer at-1');
      const body = JSON.parse(send?.body ?? '{}') as {
        message: Record<string, unknown>;
      };
      expect(body.message).toEqual({
        token: 'device-token-123',
        notification: { title: 'OneAuth', body: 'Approve sign-in request' },
        data: { kind: 'approval', challengeId: PUSH.challengeId },
        android: {
          priority: 'HIGH',
          ttl: expect.stringMatching(/^\d+s$/) as string,
          notification: { channel_id: 'approvals' },
        },
      });
    } finally {
      await g.close();
    }
  });

  it('payload carries no user data, no number, no location', () => {
    const json = JSON.stringify(buildFcmMessage('t', PUSH, Date.now()));
    expect(json).not.toMatch(/email|number|location|ip|user/i);
  });

  it('caches the access token across sends and refreshes it near expiry', async () => {
    const g = await fakeGoogle([]);
    let now = Date.now();
    const gw = gateway(g.base, () => now);
    try {
      await gw.send('t1', PUSH);
      await gw.send('t2', PUSH);
      expect(g.tokenRequests).toHaveLength(1);
      now += 3600_000 - 30_000; // inside the 60 s refresh margin
      await gw.send('t3', PUSH);
      expect(g.tokenRequests).toHaveLength(2);
      expect(g.sendRequests[2]?.headers.authorization).toBe('Bearer at-2');
    } finally {
      await g.close();
    }
  });

  it('concurrent sends share one token request', async () => {
    const g = await fakeGoogle([]);
    const gw = gateway(g.base);
    try {
      await Promise.all([
        gw.send('a', PUSH),
        gw.send('b', PUSH),
        gw.send('c', PUSH),
      ]);
      expect(g.tokenRequests).toHaveLength(1);
    } finally {
      await g.close();
    }
  });

  it('UNREGISTERED (404) -> invalid_token', async () => {
    const g = await fakeGoogle([
      {
        status: 404,
        body: {
          error: {
            code: 404,
            status: 'NOT_FOUND',
            details: [
              {
                '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                errorCode: 'UNREGISTERED',
              },
            ],
          },
        },
      },
    ]);
    try {
      expect(await gateway(g.base).send('dead', PUSH)).toEqual({
        kind: 'invalid_token',
        reason: 'UNREGISTERED',
      });
    } finally {
      await g.close();
    }
  });

  it.each([
    [503, 'UNAVAILABLE', { 'retry-after': '7' }, 7],
    [500, 'INTERNAL', {}, undefined],
    [429, 'QUOTA_EXCEEDED', { 'retry-after': '60' }, 60],
  ])(
    '%s %s -> retryable (Retry-After honoured)',
    async (status, code, headers, retryAfter) => {
      const g = await fakeGoogle([
        { status, headers, body: { error: { code: status, status: code } } },
      ]);
      try {
        expect(await gateway(g.base).send('t', PUSH)).toEqual({
          kind: 'retryable',
          reason: code,
          retryAfterSeconds: retryAfter,
        });
      } finally {
        await g.close();
      }
    },
  );

  it('401 -> retryable and the cached access token is dropped', async () => {
    const g = await fakeGoogle([
      { status: 401, body: { error: { status: 'UNAUTHENTICATED' } } },
    ]);
    const gw = gateway(g.base);
    try {
      expect((await gw.send('t', PUSH)).kind).toBe('retryable');
      await gw.send('t', PUSH);
      expect(g.tokenRequests).toHaveLength(2);
    } finally {
      await g.close();
    }
  });

  it.each([
    [400, 'INVALID_ARGUMENT'],
    [403, 'SENDER_ID_MISMATCH'],
  ])(
    '%s %s -> fatal (token NOT deleted: may be a payload/config problem)',
    async (status, code) => {
      const g = await fakeGoogle([
        {
          status,
          body: {
            error: {
              status: 'X',
              details: [
                {
                  '@type':
                    'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                  errorCode: code,
                },
              ],
            },
          },
        },
      ]);
      try {
        expect(await gateway(g.base).send('t', PUSH)).toEqual({
          kind: 'fatal',
          reason: code,
        });
      } finally {
        await g.close();
      }
    },
  );

  it('network failure -> retryable', async () => {
    const gw = new FcmGateway({
      projectId: 'p',
      serviceAccount: SA,
      baseUrl: 'http://127.0.0.1:1',
      tokenUri: 'http://127.0.0.1:1/token',
    });
    const result = await gw.send('t', PUSH);
    expect(result.kind).toBe('retryable');
    expect((result as { reason: string }).reason).toMatch(/^oauth:/);
  });

  it('token endpoint error -> retryable "oauth"', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 400 }));
    const gw = new FcmGateway({
      projectId: 'p',
      serviceAccount: SA,
      fetch: fetchFn as never,
    });
    expect(await gw.send('t', PUSH)).toEqual({
      kind: 'retryable',
      reason: 'oauth: oauth token request failed (400)',
    });
  });

  it('token endpoint without access_token -> retryable', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const gw = new FcmGateway({
      projectId: 'p',
      serviceAccount: SA,
      fetch: fetchFn as never,
    });
    expect((await gw.send('t', PUSH)).kind).toBe('retryable');
  });

  it('send network error after a good token -> retryable "network"', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }), {
          status: 200,
        }),
      )
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    const gw = new FcmGateway({
      projectId: 'p',
      serviceAccount: SA,
      fetch: fetchFn as never,
    });
    expect(await gw.send('t', PUSH)).toEqual({
      kind: 'retryable',
      reason: 'network: TypeError',
    });
  });

  it('JWT exp is iat + 1 h (max allowed by Google)', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ access_token: 'a' }), { status: 200 }),
      );
    const gw = new FcmGateway({
      projectId: 'p',
      serviceAccount: SA,
      fetch: fetchFn as never,
    });
    await gw.getAccessToken();
    const init = fetchFn.mock.calls[0]?.[1] as { body: string };
    const claims = decodeJwt(
      new URLSearchParams(init.body).get('assertion') ?? '',
    );
    expect(claims.aud).toBe('https://oauth2.googleapis.com/token');
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(3600);
  });
});

describe('fcmErrorCode', () => {
  it('prefers the FcmError detail, falls back to status, else undefined', () => {
    expect(
      fcmErrorCode({
        error: {
          status: 'NOT_FOUND',
          details: [
            {
              '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
              errorCode: 'UNREGISTERED',
            },
          ],
        },
      }),
    ).toBe('UNREGISTERED');
    expect(fcmErrorCode({ error: { status: 'INTERNAL' } })).toBe('INTERNAL');
    expect(fcmErrorCode(null)).toBeUndefined();
    expect(fcmErrorCode('x')).toBeUndefined();
  });
});

describe('loadServiceAccount', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oneauth-fcm-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a valid service-account JSON', () => {
    const path = join(dir, 'sa.json');
    writeFileSync(path, JSON.stringify(SA));
    expect(loadServiceAccount(path).client_email).toBe(SA.client_email);
  });

  it('missing file / bad JSON / wrong shape -> clear errors without the key material', () => {
    expect(() => loadServiceAccount(join(dir, 'missing.json'))).toThrow(
      'cannot be read',
    );
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{not json');
    expect(() => loadServiceAccount(bad)).toThrow('not valid JSON');
    const wrong = join(dir, 'wrong.json');
    writeFileSync(
      wrong,
      JSON.stringify({ client_email: 'nope', private_key: 'secret-material' }),
    );
    let message = '';
    try {
      loadServiceAccount(wrong);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('invalid');
    expect(message).not.toContain('secret-material');
  });
});
