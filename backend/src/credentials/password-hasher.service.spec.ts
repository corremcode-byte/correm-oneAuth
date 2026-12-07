import { PasswordHasher } from './password-hasher.service.js';

const PEPPER = Buffer.alloc(32, 7).toString('base64');
const OTHER_PEPPER = Buffer.alloc(32, 8).toString('base64');

interface HasherOptions {
  pepper?: string;
  memoryCost?: number;
  timeCost?: number;
  parallelism?: number;
}

function makeHasher(options: HasherOptions = {}): PasswordHasher {
  const values: Record<string, unknown> = {
    PASSWORD_PEPPER: options.pepper ?? PEPPER,
    ARGON2_MEMORY_KIB: options.memoryCost ?? 19456,
    ARGON2_TIME_COST: options.timeCost ?? 2,
    ARGON2_PARALLELISM: options.parallelism ?? 1,
  };
  return new PasswordHasher({ get: (key: string) => values[key] } as never);
}

const PASSWORD = 'zebra-copper-lantern-mosaic';

describe('PasswordHasher', () => {
  const hasher = makeHasher();

  it('takes the argon2 parameters from config', () => {
    expect(hasher.params).toEqual({
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  });

  describe('hash', () => {
    it('produces an argon2id PHC string with the configured parameters', async () => {
      const hash = await hasher.hash(PASSWORD);
      expect(hash.startsWith('$argon2id$')).toBe(true);
      expect(hash).toContain('m=19456,t=2,p=1');
    });

    it('never contains the plain password', async () => {
      const hash = await hasher.hash(PASSWORD);
      expect(hash).not.toContain(PASSWORD);
    });

    it('is salted: the same password hashes differently each time', async () => {
      const [a, b] = await Promise.all([
        hasher.hash(PASSWORD),
        hasher.hash(PASSWORD),
      ]);
      expect(a).not.toBe(b);
      expect(await hasher.verify(a, PASSWORD)).toBe(true);
      expect(await hasher.verify(b, PASSWORD)).toBe(true);
    });
  });

  describe('verify', () => {
    let stored: string;
    beforeAll(async () => {
      stored = await hasher.hash(PASSWORD);
    });

    it('returns true for the correct password', async () => {
      expect(await hasher.verify(stored, PASSWORD)).toBe(true);
    });

    it('returns false for a wrong password', async () => {
      expect(await hasher.verify(stored, `${PASSWORD}x`)).toBe(false);
    });

    it('is case-sensitive', async () => {
      expect(await hasher.verify(stored, PASSWORD.toUpperCase())).toBe(false);
    });

    it('returns false for an empty password', async () => {
      expect(await hasher.verify(stored, '')).toBe(false);
    });

    it('returns false when the pepper differs (pepper is part of the hash input)', async () => {
      const otherPepper = makeHasher({ pepper: OTHER_PEPPER });
      expect(await otherPepper.verify(stored, PASSWORD)).toBe(false);
    });

    it('still verifies hashes made with other argon2 parameters (params live in the PHC string)', async () => {
      const older = makeHasher({ timeCost: 3 });
      const oldHash = await older.hash(PASSWORD);
      expect(await hasher.verify(oldHash, PASSWORD)).toBe(true);
    });

    it.each([
      ['an empty string', ''],
      ['garbage', 'not-a-hash'],
      ['a truncated PHC string', '$argon2id$v=19$m=19456,t=2,p=1$abc'],
      [
        'a bcrypt hash',
        '$2b$10$abcdefghijklmnopqrstuuMZ7tP8m1Zt4P3j1qE9b7R0Q0bW0x1yG',
      ],
    ])(
      'returns false (never throws) for %s as the stored hash',
      async (_label, bad) => {
        await expect(hasher.verify(bad, PASSWORD)).resolves.toBe(false);
      },
    );
  });

  describe('NFKC normalisation', () => {
    it('treats the "ﬁ" ligature the same as "fi"', async () => {
      const stored = await hasher.hash('ﬁnancial-report-zebra');
      expect(await hasher.verify(stored, 'financial-report-zebra')).toBe(true);
    });

    it('treats full-width characters the same as ASCII', async () => {
      const stored = await hasher.hash('ＺＥＢＲＡ-copper-lantern');
      expect(await hasher.verify(stored, 'ZEBRA-copper-lantern')).toBe(true);
    });

    it('treats composed and decomposed accents the same', async () => {
      const composed = 'café-zebra-lantern';
      const decomposed = 'café-zebra-lantern';
      const stored = await hasher.hash(composed);
      expect(await hasher.verify(stored, decomposed)).toBe(true);
    });
  });

  describe('needsRehash', () => {
    it('is false for a hash made with the current parameters', async () => {
      const stored = await hasher.hash(PASSWORD);
      expect(hasher.needsRehash(stored)).toBe(false);
    });

    it.each([
      ['time cost', { timeCost: 3 }],
      ['memory cost', { memoryCost: 20480 }],
      ['parallelism', { parallelism: 2 }],
    ])('is true when the %s changes', async (_label, change) => {
      const stored = await hasher.hash(PASSWORD);
      expect(makeHasher(change).needsRehash(stored)).toBe(true);
    });

    it.each(['', 'not-a-hash', '$argon2id$broken'])(
      'is true (never throws) for malformed hash %j',
      (bad) => {
        expect(() => hasher.needsRehash(bad)).not.toThrow();
        expect(hasher.needsRehash(bad)).toBe(true);
      },
    );
  });

  describe('verifyDummy', () => {
    it('always returns false, even for an arbitrary password', async () => {
      const fresh = makeHasher();
      expect(await fresh.verifyDummy(PASSWORD)).toBe(false);
      expect(await fresh.verifyDummy('')).toBe(false);
    });

    it('computes the dummy hash only once and reuses it', async () => {
      const fresh = makeHasher();
      const spy = vi.spyOn(fresh, 'hash');
      await fresh.verifyDummy('one-password-here');
      await fresh.verifyDummy('another-password');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('costs about as much as a real verification (non-trivial time)', async () => {
      const fresh = makeHasher();
      await fresh.verifyDummy('warm-up-password'); // builds the dummy hash
      const verifySpy = vi.spyOn(fresh, 'verify');
      const started = performance.now();
      await fresh.verifyDummy(PASSWORD);
      const elapsed = performance.now() - started;
      expect(verifySpy).toHaveBeenCalledTimes(1);
      // A real argon2id verify with m=19 MiB, t=2 takes well over a few ms.
      expect(elapsed).toBeGreaterThan(5);
    });
  });
});
