import { createPublicKey, randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { decryptWithKek } from './key-encryption.js';
import { KeysService } from './keys.service.js';

const DAY_MS = 86_400_000;
const T0 = new Date('2026-12-01T00:00:00.000Z');
const KEK_B64 = randomBytes(32).toString('base64');

interface Row {
  id: string;
  alg: string;
  publicJwk: { kty?: string; crv?: string; x?: string; y?: string };
  privateKeyCiphertext: Uint8Array;
  kekId: string;
  status: 'active' | 'retired';
  activatedAt: Date;
  retiredAt: Date | null;
  verifyUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Minimal in-memory stand-in for prisma.signingKey (only what KeysService uses). */
function makeStore() {
  const rows: Row[] = [];
  const signingKey = {
    findFirst: vi.fn(({ where }: { where: { status: string } }) =>
      Promise.resolve(rows.find((r) => r.status === where.status) ?? null),
    ),
    findMany: vi.fn(
      ({
        where,
      }: {
        where: { OR: [unknown, { verifyUntil: { gt: Date } }] };
      }) => {
        const gt = where.OR[1].verifyUntil.gt.getTime();
        return Promise.resolve(
          rows
            .filter(
              (r) =>
                r.status === 'active' ||
                (r.status === 'retired' &&
                  r.verifyUntil !== null &&
                  r.verifyUntil.getTime() > gt),
            )
            .sort((a, b) => b.activatedAt.getTime() - a.activatedAt.getTime()),
        );
      },
    ),
    update: vi.fn(
      ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw new Error('not found');
        Object.assign(row, data);
        return Promise.resolve(row);
      },
    ),
    create: vi.fn(
      ({
        data,
      }: {
        data: Omit<
          Row,
          'retiredAt' | 'verifyUntil' | 'createdAt' | 'updatedAt'
        >;
      }) => {
        const row: Row = {
          ...data,
          retiredAt: null,
          verifyUntil: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        rows.push(row);
        return Promise.resolve(row);
      },
    ),
  };
  const tx = {
    $queryRaw: vi.fn(() => Promise.resolve([{ ok: 1 }])),
    signingKey,
  };
  const prisma = {
    signingKey,
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { rows, signingKey, tx, prisma };
}

type Store = ReturnType<typeof makeStore>;

function makeConfig(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    KEK: KEK_B64,
    KEK_ID: 'kek-test-1',
    JWT_KEY_ROTATION_DAYS: 90,
    JWT_ACCESS_TOKEN_TTL_SECONDS: 600,
    ...overrides,
  };
  return { get: (k: string) => values[k] } as never;
}

function makeService(
  store: Store = makeStore(),
  configOverrides: Record<string, unknown> = {},
) {
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const service = new KeysService(
    store.prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    makeConfig(configOverrides),
  );
  return { service, audit, store };
}

describe('KeysService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('constructor', () => {
    it('fails fast when KEK is missing', () => {
      expect(() => makeService(makeStore(), { KEK: undefined })).toThrow(
        'KEK is not configured',
      );
    });
  });

  describe('getActiveSigningKey', () => {
    it('creates the first key when none exists and caches it', async () => {
      const { service, store } = makeService();
      const first = await service.getActiveSigningKey();

      expect(store.signingKey.create).toHaveBeenCalledTimes(1);
      expect(store.tx.$queryRaw).toHaveBeenCalledTimes(1); // advisory lock
      expect(store.rows).toHaveLength(1);
      expect(first.kid).toBe(store.rows[0]?.id);
      expect(first.privateKey.type).toBe('private');
      expect(first.privateKey.asymmetricKeyType).toBe('ec');
      expect(first.privateKey.asymmetricKeyDetails?.namedCurve).toBe(
        'prime256v1',
      );

      const findCalls = store.signingKey.findFirst.mock.calls.length;
      const second = await service.getActiveSigningKey();
      expect(second).toBe(first);
      expect(store.signingKey.findFirst.mock.calls.length).toBe(findCalls);
      expect(store.signingKey.create).toHaveBeenCalledTimes(1);
    });

    it('re-reads the DB after the 60 s cache window but keeps the same key while fresh', async () => {
      const { service, store } = makeService();
      const first = await service.getActiveSigningKey();
      const findCalls = store.signingKey.findFirst.mock.calls.length;

      vi.setSystemTime(T0.getTime() + 61_000);
      const again = await service.getActiveSigningKey();
      expect(store.signingKey.findFirst.mock.calls.length).toBe(findCalls + 1);
      expect(again.kid).toBe(first.kid);
      expect(store.signingKey.create).toHaveBeenCalledTimes(1);
    });

    it('loads an existing active key written by another instance (shared DB)', async () => {
      const store = makeStore();
      const a = makeService(store).service;
      const keyA = await a.getActiveSigningKey();
      const b = makeService(store).service;
      const keyB = await b.getActiveSigningKey();
      expect(keyB.kid).toBe(keyA.kid);
      expect(store.signingKey.create).toHaveBeenCalledTimes(1);
      const derA = keyA.privateKey.export({ format: 'der', type: 'pkcs8' });
      const derB = keyB.privateKey.export({ format: 'der', type: 'pkcs8' });
      expect(derA.equals(derB)).toBe(true);
    });

    it('rotates when the cached active key becomes due', async () => {
      const { service, store } = makeService();
      const first = await service.getActiveSigningKey();
      vi.setSystemTime(T0.getTime() + 90 * DAY_MS);
      const next = await service.getActiveSigningKey();
      expect(next.kid).not.toBe(first.kid);
      expect(store.rows.find((r) => r.id === first.kid)?.status).toBe(
        'retired',
      );
    });

    it('throws a clear error when the key was encrypted under a different KEK_ID', async () => {
      const store = makeStore();
      await makeService(store).service.getActiveSigningKey();
      const other = makeService(store, { KEK_ID: 'kek-test-2' }).service;
      await expect(other.getActiveSigningKey()).rejects.toThrow(
        /encrypted with KEK "kek-test-1" but the configured KEK_ID is "kek-test-2"/,
      );
    });

    it('fails to decrypt with the right KEK_ID label but a different KEK value', async () => {
      const store = makeStore();
      await makeService(store).service.getActiveSigningKey();
      const other = makeService(store, {
        KEK: randomBytes(32).toString('base64'),
      }).service;
      await expect(other.getActiveSigningKey()).rejects.toThrow();
    });
  });

  describe('key storage at rest', () => {
    it('stores only ciphertext (not the plaintext DER) bound to kid + KEK id', async () => {
      const { service, store } = makeService();
      const key = await service.getActiveSigningKey();
      const row = store.rows[0];
      if (!row) throw new Error('row missing');
      const der = key.privateKey.export({ format: 'der', type: 'pkcs8' });
      const ciphertext = Buffer.from(row.privateKeyCiphertext);

      expect(row.kekId).toBe('kek-test-1');
      expect(row.alg).toBe('ES256');
      expect(ciphertext.indexOf(der)).toBe(-1);
      expect(ciphertext[0]).toBe(1); // envelope version
      // Decrypts only with the exact AAD (kid + KEK id).
      const kek = Buffer.from(KEK_B64, 'base64');
      const plain = decryptWithKek(
        kek,
        ciphertext,
        `oneauth:signing-key:v1:${row.id}:kek-test-1`,
      );
      expect(plain.equals(der)).toBe(true);
      // The public JWK stored in the row has no private part.
      expect(Object.keys(row.publicJwk).sort()).toEqual([
        'crv',
        'kty',
        'x',
        'y',
      ]);
      expect(JSON.stringify(store.signingKey.create.mock.calls)).not.toContain(
        '"d"',
      );
    });

    it('binds the ciphertext to its kid: swapping ciphertexts between rows fails to decrypt', async () => {
      const store = makeStore();
      const { service } = makeService(store);
      await service.rotate(true);
      await service.rotate(true);
      const [retired, active] = store.rows;
      if (!retired || !active) throw new Error('rows missing');
      expect(active.status).toBe('active');
      const tmp = active.privateKeyCiphertext;
      active.privateKeyCiphertext = retired.privateKeyCiphertext;
      retired.privateKeyCiphertext = tmp;

      const fresh = makeService(store).service;
      await expect(fresh.getActiveSigningKey()).rejects.toThrow();
    });
  });

  describe('rotateIfDue / rotate', () => {
    it('returns true and creates a key when none exists', async () => {
      const { service, store } = makeService();
      await expect(service.rotateIfDue()).resolves.toBe(true);
      expect(store.rows).toHaveLength(1);
      expect(store.rows[0]?.status).toBe('active');
    });

    it('returns false when the active key is fresh (no new key, no audit)', async () => {
      const { service, store, audit } = makeService();
      await service.rotateIfDue();
      audit.record.mockClear();
      vi.setSystemTime(T0.getTime() + 89 * DAY_MS);
      await expect(service.rotateIfDue()).resolves.toBe(false);
      expect(store.rows).toHaveLength(1);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('rotates exactly when JWT_KEY_ROTATION_DAYS have passed and retires the old key', async () => {
      const { service, store } = makeService();
      await service.rotateIfDue();
      const oldId = store.rows[0]?.id;

      const rotationTime = T0.getTime() + 90 * DAY_MS;
      vi.setSystemTime(rotationTime);
      await expect(service.rotateIfDue()).resolves.toBe(true);

      expect(store.rows).toHaveLength(2);
      const old = store.rows.find((r) => r.id === oldId);
      const current = store.rows.find((r) => r.status === 'active');
      expect(old?.status).toBe('retired');
      expect(old?.retiredAt?.getTime()).toBe(rotationTime);
      // verifyUntil = now + access TTL (600 s) + 300 s margin.
      expect(old?.verifyUntil?.getTime()).toBe(
        rotationTime + (600 + 300) * 1000,
      );
      expect(current?.id).not.toBe(oldId);
      expect(current?.activatedAt.getTime()).toBe(rotationTime);
      expect(store.rows.filter((r) => r.status === 'active')).toHaveLength(1);
    });

    it('re-checks inside the lock: a concurrent caller that already rotated is not rotated again', async () => {
      const { service, store, audit } = makeService();
      await service.rotateIfDue();
      vi.setSystemTime(T0.getTime() + 90 * DAY_MS);
      const stale = { ...store.rows[0] } as Row;
      // Another instance rotates first...
      await makeService(store).service.rotate(false);
      audit.record.mockClear();
      const createCalls = store.signingKey.create.mock.calls.length;
      // ...while this instance still saw the old (due) key outside the lock.
      store.signingKey.findFirst.mockResolvedValueOnce(stale);

      await service.rotateIfDue();
      expect(store.signingKey.create.mock.calls.length).toBe(createCalls);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('rotate(true) forces a new key even when fresh', async () => {
      const { service, store } = makeService();
      const first = await service.rotate(false);
      const second = await service.rotate(true);
      expect(second.id).not.toBe(first.id);
      expect(store.rows.find((r) => r.id === first.id)?.status).toBe('retired');
    });

    it('rotate(false) on a fresh key returns the current row unchanged', async () => {
      const { service, store } = makeService();
      const first = await service.rotate(false);
      const again = await service.rotate(false);
      expect(again.id).toBe(first.id);
      expect(store.rows).toHaveLength(1);
    });

    it('audits the rotation with kid / previousKid / forced and no key material', async () => {
      const { service, audit, store } = makeService();
      const first = await service.rotate(false);
      expect(audit.record).toHaveBeenLastCalledWith({
        eventType: AuditEvent.SIGNING_KEY_ROTATED,
        result: 'success',
        actorType: 'system',
        metadata: { kid: first.id, previousKid: null, forced: false },
      });

      const second = await service.rotate(true);
      expect(audit.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          metadata: { kid: second.id, previousKid: first.id, forced: true },
        }),
      );

      const serialized = JSON.stringify(audit.record.mock.calls);
      for (const row of store.rows) {
        expect(serialized).not.toContain(
          Buffer.from(row.privateKeyCiphertext).toString('base64'),
        );
        expect(serialized).not.toContain(
          Buffer.from(row.privateKeyCiphertext).toString('hex'),
        );
      }
      expect(serialized).not.toContain('"d"');
      expect(serialized).not.toContain('privateKey');
    });

    it('drops the cached active key after a rotation so the new key signs', async () => {
      const { service } = makeService();
      const first = await service.getActiveSigningKey();
      const rotated = await service.rotate(true);
      const next = await service.getActiveSigningKey();
      expect(next.kid).toBe(rotated.id);
      expect(next.kid).not.toBe(first.kid);
    });

    it('does not create a key if the transaction fails (e.g. DB down)', async () => {
      const { service, store, audit } = makeService();
      store.prisma.$transaction.mockRejectedValueOnce(
        new Error('connection refused'),
      );
      await expect(service.rotate(false)).rejects.toThrow('connection refused');
      expect(store.rows).toHaveLength(0);
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  describe('getJwks', () => {
    it('returns an empty key set when no keys exist', async () => {
      const { service } = makeService();
      await expect(service.getJwks()).resolves.toEqual({ keys: [] });
    });

    it('publishes only public fields and never the private scalar "d"', async () => {
      const { service } = makeService();
      const active = await service.getActiveSigningKey();
      const jwks = await service.getJwks();

      expect(jwks.keys).toHaveLength(1);
      const jwk = jwks.keys[0];
      expect(Object.keys(jwk ?? {}).sort()).toEqual([
        'alg',
        'crv',
        'kid',
        'kty',
        'use',
        'x',
        'y',
      ]);
      expect(jwk).toMatchObject({
        kty: 'EC',
        crv: 'P-256',
        alg: 'ES256',
        use: 'sig',
        kid: active.kid,
      });
      expect(JSON.stringify(jwks)).not.toMatch(/"d"/);

      // x / y match the actual public key of the active private key.
      const expected = createPublicKey(active.privateKey).export({
        format: 'jwk',
      });
      expect(jwk?.x).toBe(expected.x);
      expect(jwk?.y).toBe(expected.y);
    });

    it('keeps a retired key in JWKS until verifyUntil, then drops it', async () => {
      const { service } = makeService();
      const first = await service.rotate(false);
      const rotationTime = T0.getTime() + 90 * DAY_MS;
      vi.setSystemTime(rotationTime);
      const second = await service.rotate(false);

      let kids = (await service.getJwks()).keys.map((k) => k.kid);
      expect(kids).toEqual([second.id, first.id]); // newest first

      vi.setSystemTime(rotationTime + 900_000 - 1);
      kids = (await service.getJwks()).keys.map((k) => k.kid);
      expect(kids).toContain(first.id);

      vi.setSystemTime(rotationTime + 900_000);
      kids = (await service.getJwks()).keys.map((k) => k.kid);
      expect(kids).toEqual([second.id]);
    });
  });

  describe('getVerificationKey', () => {
    it('returns the public key for the active kid', async () => {
      const { service } = makeService();
      const active = await service.getActiveSigningKey();
      const key = await service.getVerificationKey(active.kid);
      expect(key?.type).toBe('public');
      expect(key?.export({ format: 'jwk' })).toEqual(
        createPublicKey(active.privateKey).export({ format: 'jwk' }),
      );
    });

    it('serves later lookups of a known kid from memory', async () => {
      const { service, store } = makeService();
      const active = await service.getActiveSigningKey();
      await service.getVerificationKey(active.kid);
      const loads = store.signingKey.findMany.mock.calls.length;
      await service.getVerificationKey(active.kid);
      await service.getVerificationKey(active.kid);
      expect(store.signingKey.findMany.mock.calls.length).toBe(loads);
    });

    it('returns null for an unknown kid and throttles DB reloads to one per 10 s', async () => {
      const { service, store } = makeService();
      await service.getActiveSigningKey();
      const before = store.signingKey.findMany.mock.calls.length;

      await expect(
        service.getVerificationKey('unknown-kid-1'),
      ).resolves.toBeNull();
      expect(store.signingKey.findMany.mock.calls.length).toBe(before + 1);

      // Flood of unknown kids within 10 s: no extra DB queries.
      for (let i = 0; i < 5; i++) {
        await expect(
          service.getVerificationKey(`unknown-kid-${i + 2}`),
        ).resolves.toBeNull();
      }
      expect(store.signingKey.findMany.mock.calls.length).toBe(before + 1);

      vi.setSystemTime(T0.getTime() + 10_000);
      await expect(
        service.getVerificationKey('unknown-kid-x'),
      ).resolves.toBeNull();
      expect(store.signingKey.findMany.mock.calls.length).toBe(before + 2);
    });

    it('finds a key created by another instance after the throttle window', async () => {
      const store = makeStore();
      const verifier = makeService(store).service;
      await expect(verifier.getVerificationKey('nope')).resolves.toBeNull();

      const signer = makeService(store).service;
      const active = await signer.getActiveSigningKey();
      // Still inside the throttle window on the verifier instance.
      await expect(verifier.getVerificationKey(active.kid)).resolves.toBeNull();
      vi.setSystemTime(T0.getTime() + 10_001);
      await expect(
        verifier.getVerificationKey(active.kid),
      ).resolves.not.toBeNull();
    });

    it('still returns a retired-but-retained key', async () => {
      const { service } = makeService();
      const first = await service.rotate(false);
      await service.rotate(true);
      const key = await service.getVerificationKey(first.id);
      expect(key?.type).toBe('public');
    });

    it('returns null for a retired key whose verifyUntil has passed (fresh instance)', async () => {
      const store = makeStore();
      const { service } = makeService(store);
      const first = await service.rotate(false);
      await service.rotate(true);
      vi.setSystemTime(T0.getTime() + 900_000);
      const fresh = makeService(store).service;
      await expect(fresh.getVerificationKey(first.id)).resolves.toBeNull();
    });

    // Regression (fixed): verifyKeys is a cache with no expiry. Once an instance has loaded a
    // retired key, getVerificationKey keeps returning it after verifyUntil (and
    // after a forced rotation for compromise) until the process restarts, so
    // tokens minted with a leaked retired key would still verify on that
    // instance. Expected: retired keys stop verifying after verifyUntil.
    it('stops returning a cached retired key after its verifyUntil', async () => {
      const { service } = makeService();
      const first = await service.rotate(false);
      await service.rotate(true);
      expect(await service.getVerificationKey(first.id)).not.toBeNull();
      vi.setSystemTime(T0.getTime() + 900_000 + 60_000);
      await expect(service.getVerificationKey(first.id)).resolves.toBeNull();
    });
  });
});
