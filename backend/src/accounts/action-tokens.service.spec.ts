import { sha256 } from '../common/crypto.js';
import { ActionTokensService } from './action-tokens.service.js';

const T0 = new Date('2026-12-07T10:00:00.000Z');
const USER = { id: 'user-1', email: 'alice@example.com', status: 'active' };

function makeDb() {
  return {
    actionToken: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue(null),
    },
  };
}

function makeService() {
  const prisma = makeDb();
  const service = new ActionTokensService(prisma as never);
  return { service, prisma };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tok-1',
    type: 'password_reset',
    consumedAt: null,
    expiresAt: new Date(T0.getTime() + 60_000),
    user: USER,
    ...overrides,
  };
}

const VALID_TOKEN = 'a'.repeat(43);

describe('ActionTokensService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('issue', () => {
    it('returns a 256-bit base64url token and stores only its SHA-256', async () => {
      const { service, prisma } = makeService();
      const token = await service.issue(
        'invite',
        'user-1',
        3_600_000,
        'admin-1',
      );
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(prisma.actionToken.create).toHaveBeenCalledWith({
        data: {
          tokenHash: sha256(token),
          type: 'invite',
          userId: 'user-1',
          expiresAt: new Date(T0.getTime() + 3_600_000),
          createdBy: 'admin-1',
        },
      });
      expect(
        JSON.stringify(prisma.actionToken.create.mock.calls),
      ).not.toContain(token);
    });

    it('expires older live tokens of the same type for the user before creating the new one', async () => {
      const { service, prisma } = makeService();
      await service.issue('password_reset', 'user-1', 1_800_000);
      expect(prisma.actionToken.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          type: 'password_reset',
          consumedAt: null,
          expiresAt: { gt: T0 },
        },
        data: { expiresAt: T0 },
      });
      expect(
        prisma.actionToken.updateMany.mock.invocationCallOrder[0],
      ).toBeLessThan(
        prisma.actionToken.create.mock.invocationCallOrder[0] as number,
      );
    });

    it('createdBy defaults to null', async () => {
      const { service, prisma } = makeService();
      await service.issue('password_reset', 'user-1', 1_000);
      expect(prisma.actionToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ createdBy: null }),
      });
    });

    it('uses the given transaction client', async () => {
      const { service, prisma } = makeService();
      const tx = makeDb();
      await service.issue('invite', 'user-1', 1_000, null, tx as never);
      expect(tx.actionToken.updateMany).toHaveBeenCalled();
      expect(tx.actionToken.create).toHaveBeenCalled();
      expect(prisma.actionToken.create).not.toHaveBeenCalled();
    });

    it('two issues give different tokens', async () => {
      const { service } = makeService();
      expect(await service.issue('invite', 'u', 1)).not.toBe(
        await service.issue('invite', 'u', 1),
      );
    });
  });

  describe('findValid', () => {
    it('valid token -> id and user (looked up by hash)', async () => {
      const { service, prisma } = makeService();
      prisma.actionToken.findUnique.mockResolvedValue(row());
      expect(await service.findValid('password_reset', VALID_TOKEN)).toEqual({
        id: 'tok-1',
        user: USER,
      });
      expect(prisma.actionToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: sha256(VALID_TOKEN) },
        include: { user: true },
      });
    });

    it.each([
      ['too short', 'a'.repeat(42)],
      ['too long', 'a'.repeat(44)],
      ['illegal characters', `${'a'.repeat(42)}=`],
      ['SQL injection', `' OR '1'='1' --${'a'.repeat(28)}`],
      ['empty', ''],
    ])(
      'malformed token (%s) -> null without a DB lookup',
      async (_label, token) => {
        const { service, prisma } = makeService();
        expect(await service.findValid('password_reset', token)).toBeNull();
        expect(prisma.actionToken.findUnique).not.toHaveBeenCalled();
      },
    );

    it('unknown token -> null', async () => {
      const { service } = makeService();
      expect(await service.findValid('password_reset', VALID_TOKEN)).toBeNull();
    });

    it('wrong type (invite token used for reset) -> null', async () => {
      const { service, prisma } = makeService();
      prisma.actionToken.findUnique.mockResolvedValue(row({ type: 'invite' }));
      expect(await service.findValid('password_reset', VALID_TOKEN)).toBeNull();
    });

    it('consumed -> null', async () => {
      const { service, prisma } = makeService();
      prisma.actionToken.findUnique.mockResolvedValue(
        row({ consumedAt: new Date(T0.getTime() - 1) }),
      );
      expect(await service.findValid('password_reset', VALID_TOKEN)).toBeNull();
    });

    it('expired (including exactly now) -> null', async () => {
      const { service, prisma } = makeService();
      prisma.actionToken.findUnique.mockResolvedValueOnce(
        row({ expiresAt: new Date(T0.getTime() - 1) }),
      );
      expect(await service.findValid('password_reset', VALID_TOKEN)).toBeNull();
      prisma.actionToken.findUnique.mockResolvedValueOnce(
        row({ expiresAt: new Date(T0.getTime()) }),
      );
      expect(await service.findValid('password_reset', VALID_TOKEN)).toBeNull();
    });
  });

  describe('consume', () => {
    it('atomic conditional update -> true when exactly one row changed', async () => {
      const { service, prisma } = makeService();
      prisma.actionToken.updateMany.mockResolvedValue({ count: 1 });
      expect(await service.consume('tok-1')).toBe(true);
      expect(prisma.actionToken.updateMany).toHaveBeenCalledWith({
        where: { id: 'tok-1', consumedAt: null, expiresAt: { gt: T0 } },
        data: { consumedAt: T0 },
      });
    });

    it('already consumed / expired meanwhile (count 0) -> false (duplicate submit)', async () => {
      const { service, prisma } = makeService();
      prisma.actionToken.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      expect(await service.consume('tok-1')).toBe(true);
      expect(await service.consume('tok-1')).toBe(false);
    });

    it('uses the given transaction client', async () => {
      const { service, prisma } = makeService();
      const tx = makeDb();
      tx.actionToken.updateMany.mockResolvedValue({ count: 1 });
      expect(await service.consume('tok-1', tx as never)).toBe(true);
      expect(prisma.actionToken.updateMany).not.toHaveBeenCalled();
    });
  });
});
