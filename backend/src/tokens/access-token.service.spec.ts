import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { HttpStatus, Logger } from '@nestjs/common';
import { decodeJwt, decodeProtectedHeader, SignJWT } from 'jose';
import type { AuditService } from '../audit/audit.service.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { KeysService } from '../keys/keys.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AccessTokenService } from './access-token.service.js';

const ISSUER = 'https://auth.test.example';
const AUDIENCE = 'oneauth-api';
const TTL = 600;
const T0 = new Date('2026-12-01T10:00:00.000Z');

const config = {
  get: (k: string) =>
    ({
      JWT_ISSUER: ISSUER,
      JWT_AUDIENCE: AUDIENCE,
      JWT_ACCESS_TOKEN_TTL_SECONDS: TTL,
      KEK: randomBytes(32).toString('base64'),
      KEK_ID: 'kek-test-1',
      JWT_KEY_ROTATION_DAYS: 90,
    })[k],
} as never;

/** Fake Key Service: one active key plus any number of "retained" keys. */
function makeKeys() {
  const pairs = new Map<
    string,
    { privateKey: KeyObject; publicKey: KeyObject }
  >();
  let activeKid = '';
  const addKey = (kid: string) => {
    pairs.set(kid, generateKeyPairSync('ec', { namedCurve: 'P-256' }));
    activeKid = kid;
  };
  addKey('kid-1');
  const keys = {
    getActiveSigningKey: vi.fn(() => {
      const pair = pairs.get(activeKid);
      if (!pair) throw new Error('no key');
      return Promise.resolve({ kid: activeKid, privateKey: pair.privateKey });
    }),
    getVerificationKey: vi.fn((kid: string) =>
      Promise.resolve(pairs.get(kid)?.publicKey ?? null),
    ),
  };
  return { keys, pairs, addKey, retire: (kid: string) => pairs.delete(kid) };
}

function makeService() {
  const fake = makeKeys();
  const service = new AccessTokenService(
    fake.keys as unknown as KeysService,
    config,
  );
  return { service, ...fake };
}

const INPUT = { userId: 'user-1', deviceId: 'device-1', scope: 'app' };

async function expectApiError(
  promise: Promise<unknown>,
  code: ErrorCode,
): Promise<ApiError> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('expected rejection');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  const apiError = error as ApiError;
  expect(apiError.code).toBe(code);
  expect(apiError.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
  return apiError;
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Builds a token with the active key but custom header/claims. */
async function forge(
  privateKey: KeyObject | Uint8Array,
  opts: {
    alg?: string;
    kid?: string;
    typ?: string;
    iss?: string;
    aud?: string;
    claims?: Record<string, unknown>;
  } = {},
): Promise<string> {
  const header: Record<string, string> = {
    alg: opts.alg ?? 'ES256',
    typ: opts.typ ?? 'at+jwt',
  };
  if (opts.kid !== undefined) header.kid = opts.kid;
  return new SignJWT({ did: 'device-1', scope: 'app', ...opts.claims })
    .setProtectedHeader(header as never)
    .setSubject('user-1')
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('10m')
    .setJti('jti-forged')
    .sign(privateKey);
}

describe('AccessTokenService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('sign', () => {
    it('signs an ES256 at+jwt with the active kid and the documented claims', async () => {
      const { service } = makeService();
      const signed = await service.sign(INPUT);

      expect(signed.expiresIn).toBe(TTL);
      expect(decodeProtectedHeader(signed.token)).toEqual({
        alg: 'ES256',
        kid: 'kid-1',
        typ: 'at+jwt',
      });

      const claims = decodeJwt(signed.token);
      const iat = Math.floor(T0.getTime() / 1000);
      expect(claims).toEqual({
        sub: 'user-1',
        did: 'device-1',
        scope: 'app',
        iss: ISSUER,
        aud: AUDIENCE,
        iat,
        exp: iat + TTL,
        jti: signed.jti,
      });
      expect(signed.jti).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('gives every token a unique jti', async () => {
      const { service } = makeService();
      const jtis = new Set<string>();
      for (let i = 0; i < 5; i++) jtis.add((await service.sign(INPUT)).jti);
      expect(jtis.size).toBe(5);
    });

    it('propagates a Key Service failure', async () => {
      const { service, keys } = makeService();
      keys.getActiveSigningKey.mockRejectedValueOnce(new Error('KEK mismatch'));
      await expect(service.sign(INPUT)).rejects.toThrow('KEK mismatch');
    });
  });

  describe('verify', () => {
    it('round-trips sign -> verify', async () => {
      const { service } = makeService();
      const signed = await service.sign(INPUT);
      const claims = await service.verify(signed.token);
      const iat = Math.floor(T0.getTime() / 1000);
      expect(claims).toEqual({
        sub: 'user-1',
        did: 'device-1',
        scope: 'app',
        jti: signed.jti,
        iat,
        exp: iat + TTL,
      });
    });

    it('accepts a token just inside the 5 s clock tolerance after exp', async () => {
      const { service } = makeService();
      const { token } = await service.sign(INPUT);
      vi.setSystemTime(T0.getTime() + (TTL + 4) * 1000);
      await expect(service.verify(token)).resolves.toMatchObject({
        sub: 'user-1',
      });
    });

    it('rejects an expired token with ACCESS_TOKEN_EXPIRED (401)', async () => {
      const { service } = makeService();
      const { token } = await service.sign(INPUT);
      vi.setSystemTime(T0.getTime() + (TTL + 6) * 1000);
      await expectApiError(
        service.verify(token),
        ErrorCode.ACCESS_TOKEN_EXPIRED,
      );
    });

    it('rejects a wrong issuer', async () => {
      const { service, pairs } = makeService();
      const token = await forge(pairs.get('kid-1')!.privateKey, {
        kid: 'kid-1',
        iss: 'https://evil.example',
      });
      await expectApiError(service.verify(token), ErrorCode.UNAUTHENTICATED);
    });

    it('rejects a wrong audience', async () => {
      const { service, pairs } = makeService();
      const token = await forge(pairs.get('kid-1')!.privateKey, {
        kid: 'kid-1',
        aud: 'other-api',
      });
      await expectApiError(service.verify(token), ErrorCode.UNAUTHENTICATED);
    });

    it('rejects a wrong typ (plain JWT, e.g. an ID token)', async () => {
      const { service, pairs } = makeService();
      const token = await forge(pairs.get('kid-1')!.privateKey, {
        kid: 'kid-1',
        typ: 'JWT',
      });
      await expectApiError(service.verify(token), ErrorCode.UNAUTHENTICATED);
    });

    it('rejects alg "none" (unsigned token)', async () => {
      const { service } = makeService();
      const now = Math.floor(T0.getTime() / 1000);
      const token = `${b64url({ alg: 'none', typ: 'at+jwt', kid: 'kid-1' })}.${b64url(
        {
          sub: 'user-1',
          did: 'device-1',
          scope: 'app',
          iss: ISSUER,
          aud: AUDIENCE,
          iat: now,
          exp: now + TTL,
          jti: 'x',
        },
      )}.`;
      await expectApiError(service.verify(token), ErrorCode.UNAUTHENTICATED);
    });

    it('rejects an HS256 token (algorithm confusion)', async () => {
      const { service } = makeService();
      const token = await forge(new Uint8Array(randomBytes(32)), {
        alg: 'HS256',
        kid: 'kid-1',
      });
      await expectApiError(service.verify(token), ErrorCode.UNAUTHENTICATED);
    });

    it('rejects a tampered payload', async () => {
      const { service } = makeService();
      const { token } = await service.sign(INPUT);
      const [h, p, s] = token.split('.');
      const payload = JSON.parse(
        Buffer.from(p ?? '', 'base64url').toString(),
      ) as Record<string, unknown>;
      payload.sub = 'admin-user';
      await expectApiError(
        service.verify(`${h}.${b64url(payload)}.${s}`),
        ErrorCode.UNAUTHENTICATED,
      );
    });

    it('rejects a tampered signature', async () => {
      const { service } = makeService();
      const { token } = await service.sign(INPUT);
      const sig = token.split('.')[2] ?? '';
      const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
      await expectApiError(
        service.verify(token.replace(/\.[^.]+$/, `.${flipped}`)),
        ErrorCode.UNAUTHENTICATED,
      );
    });

    it('rejects an unknown kid and a missing kid', async () => {
      const { service, pairs } = makeService();
      const key = pairs.get('kid-1')!.privateKey;
      await expectApiError(
        service.verify(await forge(key, { kid: 'kid-unknown' })),
        ErrorCode.UNAUTHENTICATED,
      );
      await expectApiError(
        service.verify(await forge(key)),
        ErrorCode.UNAUTHENTICATED,
      );
    });

    it('rejects a token signed by a different key that claims a known kid', async () => {
      const { service } = makeService();
      const attacker = generateKeyPairSync('ec', {
        namedCurve: 'P-256',
      }).privateKey;
      await expectApiError(
        service.verify(await forge(attacker, { kid: 'kid-1' })),
        ErrorCode.UNAUTHENTICATED,
      );
    });

    it('rejects a token missing the did or scope claim, or with a non-string did', async () => {
      const { service, pairs } = makeService();
      const key = pairs.get('kid-1')!.privateKey;
      await expectApiError(
        service.verify(
          await forge(key, { kid: 'kid-1', claims: { did: undefined } }),
        ),
        ErrorCode.UNAUTHENTICATED,
      );
      await expectApiError(
        service.verify(
          await forge(key, { kid: 'kid-1', claims: { scope: undefined } }),
        ),
        ErrorCode.UNAUTHENTICATED,
      );
      await expectApiError(
        service.verify(await forge(key, { kid: 'kid-1', claims: { did: 42 } })),
        ErrorCode.UNAUTHENTICATED,
      );
    });

    it('rejects garbage, empty and partial strings with a generic 401', async () => {
      const { service } = makeService();
      for (const garbage of [
        '',
        'not-a-jwt',
        'a.b.c',
        '...',
        'eyJhbGciOiJFUzI1NiJ9.e30',
      ]) {
        const err = await expectApiError(
          service.verify(garbage),
          ErrorCode.UNAUTHENTICATED,
        );
        expect(err.message).toBe('The access token is invalid.');
      }
    });

    it('maps a Key Service failure during verification to a generic 401 (no internals leaked)', async () => {
      const { service, keys } = makeService();
      const { token } = await service.sign(INPUT);
      keys.getVerificationKey.mockRejectedValueOnce(
        new Error('connection refused to db'),
      );
      const err = await expectApiError(
        service.verify(token),
        ErrorCode.UNAUTHENTICATED,
      );
      expect(err.message).not.toContain('db');
    });

    it('still verifies a token signed by a retired-but-retained key, and stops once it is gone', async () => {
      const { service, addKey, retire } = makeService();
      const old = await service.sign(INPUT);
      addKey('kid-2'); // rotation: kid-2 signs, kid-1 retained
      const fresh = await service.sign(INPUT);
      expect(decodeProtectedHeader(fresh.token).kid).toBe('kid-2');

      await expect(service.verify(old.token)).resolves.toMatchObject({
        jti: old.jti,
      });
      await expect(service.verify(fresh.token)).resolves.toMatchObject({
        jti: fresh.jti,
      });

      retire('kid-1');
      await expectApiError(
        service.verify(old.token),
        ErrorCode.UNAUTHENTICATED,
      );
    });
  });

  describe('with the real KeysService (rotation end to end)', () => {
    it('verifies tokens from the retired key after a rotation', async () => {
      vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      type Row = {
        id: string;
        status: string;
        activatedAt: Date;
        verifyUntil: Date | null;
      } & Record<string, unknown>;
      const rows: Row[] = [];
      const signingKey = {
        findFirst: vi.fn(({ where }: { where: { status: string } }) =>
          Promise.resolve(rows.find((r) => r.status === where.status) ?? null),
        ),
        findMany: vi.fn(() =>
          Promise.resolve(
            rows.filter(
              (r) =>
                r.status === 'active' ||
                (r.verifyUntil && r.verifyUntil.getTime() > Date.now()),
            ),
          ),
        ),
        update: vi.fn(
          ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
            Promise.resolve(
              Object.assign(
                rows.find((r) => r.id === where.id)!,
                data,
              ),
            ),
        ),
        create: vi.fn(({ data }: { data: Row }) => {
          const row = { ...data, verifyUntil: null };
          rows.push(row);
          return Promise.resolve(row);
        }),
      };
      const tx = { $queryRaw: vi.fn(() => Promise.resolve([])), signingKey };
      const prisma = {
        signingKey,
        $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      };
      const keys = new KeysService(
        prisma as unknown as PrismaService,
        { record: vi.fn(() => Promise.resolve()) } as unknown as AuditService,
        config,
      );
      const service = new AccessTokenService(keys, config);

      const before = await service.sign(INPUT);
      await keys.rotate(true);
      const after = await service.sign(INPUT);
      expect(decodeProtectedHeader(after.token).kid).not.toBe(
        decodeProtectedHeader(before.token).kid,
      );

      await expect(service.verify(before.token)).resolves.toMatchObject({
        jti: before.jti,
      });
      await expect(service.verify(after.token)).resolves.toMatchObject({
        jti: after.jti,
      });
    });
  });
});
