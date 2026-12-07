import {
  generateRecoveryCode,
  normalizeRecoveryCode,
  RECOVERY_CODE_COUNT,
  RecoveryCodesService,
} from './recovery-codes.service.js';

const PEPPER = Buffer.alloc(32, 7).toString('base64');
const OTHER_PEPPER = Buffer.alloc(32, 8).toString('base64');
/** Crockford base32: digits + letters without I, L, O, U. */
const CODE_FORMAT = /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/;
const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const USER_ID = '01890a5d-ac96-774b-bcce-b302099a8057';

function makeDb() {
  return {
    recoveryCode: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: vi.fn().mockResolvedValue({ count: RECOVERY_CODE_COUNT }),
      count: vi.fn().mockResolvedValue(0),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

function makeService(pepper = PEPPER) {
  const prisma = makeDb();
  const config = {
    get: (key: string) => (key === 'PASSWORD_PEPPER' ? pepper : undefined),
  };
  return {
    service: new RecoveryCodesService(prisma as never, config as never),
    prisma,
  };
}

describe('generateRecoveryCode', () => {
  it('has the format XXXXX-XXXXX in Crockford base32', () => {
    for (let i = 0; i < 500; i += 1) {
      expect(generateRecoveryCode()).toMatch(CODE_FORMAT);
    }
  });

  it('never uses the look-alike letters I, L, O, U', () => {
    const all = Array.from({ length: 500 }, generateRecoveryCode).join('');
    expect(all).not.toMatch(/[ILOU]/);
  });

  it('is random (no repeats over many draws)', () => {
    const codes = new Set(Array.from({ length: 1000 }, generateRecoveryCode));
    expect(codes.size).toBe(1000);
  });
});

describe('normalizeRecoveryCode', () => {
  it.each([
    ['already normalised', 'ABCDE-FGHJK', 'ABCDEFGHJK'],
    ['lower case', 'abcde-fghjk', 'ABCDEFGHJK'],
    ['missing dash', 'ABCDEFGHJK', 'ABCDEFGHJK'],
    ['spaces instead of dash', ' abcde fghjk ', 'ABCDEFGHJK'],
    ['several dashes', 'AB-CDE--FG-HJK', 'ABCDEFGHJK'],
    ['tabs/newlines', 'ABCDE\tFGHJK\n', 'ABCDEFGHJK'],
    ['O typed instead of 0', 'oO000-12345', '0000012345'],
    ['I/L typed instead of 1', 'iIlL1-22222', '1111122222'],
  ])('handles %s', (_label, input, expected) => {
    expect(normalizeRecoveryCode(input)).toBe(expected);
  });

  it('returns an empty string for empty input', () => {
    expect(normalizeRecoveryCode('')).toBe('');
  });
});

describe('RecoveryCodesService', () => {
  describe('hash', () => {
    it('is deterministic and never the plain code', () => {
      const { service } = makeService();
      const code = 'ABCDE-FGHJK';
      const hash = service.hash(code);
      expect(service.hash(code)).toBe(hash);
      expect(hash).not.toContain('ABCDE');
      expect(hash).not.toContain('ABCDEFGHJK');
      expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/); // HMAC-SHA256, base64url
    });

    it('hashes user-typed variants of the same code identically', () => {
      const { service } = makeService();
      const expected = service.hash('0ABCD-1EFGH');
      for (const variant of [
        '0abcd-1efgh',
        '0ABCD1EFGH',
        ' 0abcd 1efgh ',
        'oabcd-iefgh',
        'OABCD-LEFGH',
      ]) {
        expect(service.hash(variant)).toBe(expected);
      }
    });

    it('differs for different codes', () => {
      const { service } = makeService();
      expect(service.hash('ABCDE-FGHJK')).not.toBe(service.hash('ABCDE-FGHJM'));
    });

    it('depends on the pepper (keyed hash)', () => {
      const a = makeService(PEPPER).service;
      const b = makeService(OTHER_PEPPER).service;
      expect(a.hash('ABCDE-FGHJK')).not.toBe(b.hash('ABCDE-FGHJK'));
    });
  });

  describe('generate', () => {
    it('returns 10 unique codes in the right format', async () => {
      const { service } = makeService();
      const codes = await service.generate(USER_ID);
      expect(RECOVERY_CODE_COUNT).toBe(10);
      expect(codes).toHaveLength(10);
      expect(new Set(codes).size).toBe(10);
      for (const code of codes) expect(code).toMatch(CODE_FORMAT);
    });

    it('deletes the unused codes of the user before storing the new batch', async () => {
      const { service, prisma } = makeService();
      await service.generate(USER_ID);
      expect(prisma.recoveryCode.deleteMany).toHaveBeenCalledWith({
        where: { userId: USER_ID, usedAt: null },
      });
      const deleteOrder =
        prisma.recoveryCode.deleteMany.mock.invocationCallOrder[0] ?? 0;
      const createOrder =
        prisma.recoveryCode.createMany.mock.invocationCallOrder[0] ?? 0;
      expect(deleteOrder).toBeLessThan(createOrder);
    });

    it('stores only HMAC hashes (never the plain codes) under one batch id', async () => {
      const { service, prisma } = makeService();
      const codes = await service.generate(USER_ID);
      expect(prisma.recoveryCode.createMany).toHaveBeenCalledTimes(1);
      const [[arg]] = prisma.recoveryCode.createMany.mock.calls as [
        [{ data: Record<string, string>[] }],
      ];
      const rows = arg.data;
      expect(rows).toHaveLength(10);

      const batchIds = new Set(rows.map((row) => row.batchId));
      expect(batchIds.size).toBe(1);
      expect([...batchIds][0]).toMatch(UUID_V7);

      rows.forEach((row, index) => {
        expect(Object.keys(row).sort()).toEqual([
          'batchId',
          'codeHash',
          'userId',
        ]);
        expect(row.userId).toBe(USER_ID);
        expect(row.codeHash).toBe(service.hash(codes[index] ?? ''));
      });

      const stored = JSON.stringify(arg);
      for (const code of codes) {
        expect(stored).not.toContain(code);
        expect(stored).not.toContain(normalizeRecoveryCode(code));
      }
    });

    it('uses a new batch id and new codes on every call', async () => {
      const { service, prisma } = makeService();
      const first = await service.generate(USER_ID);
      const second = await service.generate(USER_ID);
      expect(first.some((code) => second.includes(code))).toBe(false);
      const calls = prisma.recoveryCode.createMany.mock.calls as [
        { data: { batchId: string }[] },
      ][];
      expect(calls[0]?.[0].data[0]?.batchId).not.toBe(
        calls[1]?.[0].data[0]?.batchId,
      );
    });

    it('uses the given transaction client instead of the default prisma', async () => {
      const { service, prisma } = makeService();
      const tx = makeDb();
      await service.generate(USER_ID, tx as never);
      expect(tx.recoveryCode.deleteMany).toHaveBeenCalledTimes(1);
      expect(tx.recoveryCode.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.recoveryCode.deleteMany).not.toHaveBeenCalled();
      expect(prisma.recoveryCode.createMany).not.toHaveBeenCalled();
    });

    it('propagates a database failure (codes are not returned)', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.createMany.mockRejectedValueOnce(
        new Error('db down'),
      );
      await expect(service.generate(USER_ID)).rejects.toThrow('db down');
    });
  });

  describe('countUnused', () => {
    it('counts unused codes of the user', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.count.mockResolvedValueOnce(7);
      await expect(service.countUnused(USER_ID)).resolves.toBe(7);
      expect(prisma.recoveryCode.count).toHaveBeenCalledWith({
        where: { userId: USER_ID, usedAt: null },
      });
    });

    it('uses the given transaction client', async () => {
      const { service, prisma } = makeService();
      const tx = makeDb();
      tx.recoveryCode.count.mockResolvedValueOnce(3);
      await expect(service.countUnused(USER_ID, tx as never)).resolves.toBe(3);
      expect(prisma.recoveryCode.count).not.toHaveBeenCalled();
    });
  });

  describe('findUnused', () => {
    it('returns the id of a matching unused code (looked up by hash)', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.findFirst.mockResolvedValueOnce({ id: 'code-1' });
      await expect(service.findUnused(USER_ID, 'ABCDE-FGHJK')).resolves.toBe(
        'code-1',
      );
      expect(prisma.recoveryCode.findFirst).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          codeHash: service.hash('ABCDE-FGHJK'),
          usedAt: null,
        },
        select: { id: true },
      });
    });

    it('accepts sloppy user input (lower case, no dash, spaces)', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.findFirst.mockResolvedValue({ id: 'code-1' });
      for (const input of ['abcde-fghjk', 'abcdefghjk', ' ABCDE FGHJK ']) {
        await expect(service.findUnused(USER_ID, input)).resolves.toBe(
          'code-1',
        );
      }
      const hashes = prisma.recoveryCode.findFirst.mock.calls.map(
        (call) => (call[0] as { where: { codeHash: string } }).where.codeHash,
      );
      expect(new Set(hashes)).toEqual(new Set([service.hash('ABCDE-FGHJK')]));
    });

    it('returns null when no unused code matches (wrong or already used)', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.findUnused(USER_ID, 'ABCDE-FGHJK'),
      ).resolves.toBeNull();
    });

    it.each(['', 'ABCDE', 'ABCDE-FGHJ', 'ABCDE-FGHJKM', 'ABCDE-FGHJK-12345'])(
      'returns null without a database lookup for wrong-length input %j',
      async (input) => {
        const { service, prisma } = makeService();
        await expect(service.findUnused(USER_ID, input)).resolves.toBeNull();
        expect(prisma.recoveryCode.findFirst).not.toHaveBeenCalled();
      },
    );

    it('never sends the plain code to the database', async () => {
      const { service, prisma } = makeService();
      await service.findUnused(USER_ID, 'ABCDE-FGHJK');
      const sent = JSON.stringify(prisma.recoveryCode.findFirst.mock.calls);
      expect(sent).not.toContain('ABCDE');
    });
  });

  describe('consume', () => {
    it('returns true when exactly one unused code was marked used', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.updateMany.mockResolvedValueOnce({ count: 1 });
      await expect(service.consume('code-1')).resolves.toBe(true);
      expect(prisma.recoveryCode.updateMany).toHaveBeenCalledWith({
        where: { id: 'code-1', usedAt: null },
        data: { usedAt: expect.any(Date) },
      });
    });

    it('returns false when the code was already used (single use / race)', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.consume('code-1')).resolves.toBe(false);
    });

    it('second consume of the same code fails (simulated)', async () => {
      const { service, prisma } = makeService();
      prisma.recoveryCode.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      await expect(service.consume('code-1')).resolves.toBe(true);
      await expect(service.consume('code-1')).resolves.toBe(false);
    });

    it('uses the given transaction client', async () => {
      const { service, prisma } = makeService();
      const tx = makeDb();
      await expect(service.consume('code-1', tx as never)).resolves.toBe(true);
      expect(tx.recoveryCode.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.recoveryCode.updateMany).not.toHaveBeenCalled();
    });
  });
});
