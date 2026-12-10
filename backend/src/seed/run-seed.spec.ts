import { PasswordHasher } from '../credentials/password-hasher.service.js';
import { DEFAULT_POLICIES } from '../policies/policy.schema.js';
import { runSeed, SeedError, type SeedEnv } from './run-seed.js';

const PEPPER = Buffer.alloc(32, 7).toString('base64');
const SEED_PASSWORD = 'zebra-copper-lantern-mosaic';
const SEED_EMAIL = 'Admin@Example.com';

function makeEnv(overrides: Partial<SeedEnv> = {}): SeedEnv {
  return {
    PASSWORD_PEPPER: PEPPER,
    ARGON2_MEMORY_KIB: 19456,
    ARGON2_TIME_COST: 2,
    ARGON2_PARALLELISM: 1,
    SEED_SUPERADMIN_EMAIL: SEED_EMAIL,
    SEED_SUPERADMIN_PASSWORD: SEED_PASSWORD,
    ...overrides,
  };
}

function existingPolicyRow(overrides: Record<string, unknown> = {}) {
  return {
    ...DEFAULT_POLICIES,
    id: 'policy-1',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makePrisma(options: { policy?: unknown; user?: unknown } = {}) {
  return {
    securityPolicy: {
      findFirst: vi.fn().mockResolvedValue(options.policy ?? null),
      create: vi
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve({ id: 'policy-new', createdAt: new Date(), ...data }),
        ),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue(options.user ?? null),
      create: vi
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve({ id: 'user-new', ...data }),
        ),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
    },
  };
}

type FakePrisma = ReturnType<typeof makePrisma>;

function createdUserData(prisma: FakePrisma): Record<string, unknown> {
  const [[arg]] = prisma.user.create.mock.calls as [
    [{ data: Record<string, unknown> }],
  ];
  return arg.data;
}

async function seed(prisma: FakePrisma, env: SeedEnv = makeEnv()) {
  const lines: string[] = [];
  const result = await runSeed(prisma as never, env, (line) =>
    lines.push(line),
  );
  return { result, lines };
}

describe('runSeed', () => {
  describe('security_policies row', () => {
    it('creates the row with the doc defaults when it is missing', async () => {
      const prisma = makePrisma();
      const { result, lines } = await seed(
        prisma,
        makeEnv({ SEED_SUPERADMIN_EMAIL: undefined }),
      );
      expect(result.policy).toBe('created');
      expect(prisma.securityPolicy.findFirst).toHaveBeenCalledWith({
        orderBy: { createdAt: 'asc' },
      });
      expect(prisma.securityPolicy.create).toHaveBeenCalledWith({
        data: {
          selfSignup: false,
          allowedEmailDomains: [],
          maxDevices: 3,
          attestationMode: 'off',
          passwordPolicy: DEFAULT_POLICIES.passwordPolicy,
          lockoutPolicy: DEFAULT_POLICIES.lockoutPolicy,
          sessionPolicy: DEFAULT_POLICIES.sessionPolicy,
          minAppVersion: DEFAULT_POLICIES.minAppVersion,
          recoveryPolicy: DEFAULT_POLICIES.recoveryPolicy,
        },
      });
      expect(lines).toContain(
        'Seed: security_policies row created with default values.',
      );
    });

    it('leaves an existing row unchanged', async () => {
      const prisma = makePrisma({
        policy: existingPolicyRow({ maxDevices: 7 }),
      });
      const { result, lines } = await seed(
        prisma,
        makeEnv({ SEED_SUPERADMIN_EMAIL: undefined }),
      );
      expect(result.policy).toBe('exists');
      expect(prisma.securityPolicy.create).not.toHaveBeenCalled();
      expect(lines).toContain(
        'Seed: security_policies row already exists (left unchanged).',
      );
    });

    it('is idempotent: a second run creates nothing new', async () => {
      const prisma = makePrisma();
      await seed(prisma);
      const createdPolicy = (await prisma.securityPolicy.create.mock.results[0]
        ?.value) as unknown;
      const createdUser = (await prisma.user.create.mock.results[0]?.value) as {
        role: string;
      };

      prisma.securityPolicy.findFirst.mockResolvedValue(createdPolicy);
      prisma.user.findUnique.mockResolvedValue(createdUser);
      const { result } = await seed(prisma);

      expect(result).toEqual({ policy: 'exists', superadmin: 'exists' });
      expect(prisma.securityPolicy.create).toHaveBeenCalledTimes(1);
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
      expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('superadmin', () => {
    it('creates an active, verified superadmin with an argon2id hash (not the password)', async () => {
      const prisma = makePrisma();
      const { result } = await seed(prisma);
      expect(result).toEqual({ policy: 'created', superadmin: 'created' });

      const data = createdUserData(prisma);
      expect(data).toMatchObject({
        email: 'admin@example.com',
        role: 'superadmin',
        status: 'active',
      });
      expect(data.emailVerifiedAt).toBeInstanceOf(Date);
      expect(data.passwordChangedAt).toBeInstanceOf(Date);

      const hash = data.passwordHash as string;
      expect(hash.startsWith('$argon2id$')).toBe(true);
      expect(hash).toContain('m=19456,t=2,p=1');
      expect(hash).not.toContain(SEED_PASSWORD);
      expect(JSON.stringify(prisma.user.create.mock.calls)).not.toContain(
        SEED_PASSWORD,
      );
    });

    it('hashes exactly like the API hasher (same pepper -> verifies)', async () => {
      const prisma = makePrisma();
      const env = makeEnv();
      await seed(prisma, env);
      const hash = createdUserData(prisma).passwordHash as string;
      const apiHasher = new PasswordHasher({
        get: (key: keyof SeedEnv) => env[key],
      } as never);
      expect(await apiHasher.verify(hash, SEED_PASSWORD)).toBe(true);
      expect(await apiHasher.verify(hash, 'wrong-password-here')).toBe(false);
    });

    it('normalises the email (trim + lower-case) before lookup and insert', async () => {
      const prisma = makePrisma();
      await seed(
        prisma,
        makeEnv({ SEED_SUPERADMIN_EMAIL: '  Admin@EXAMPLE.com ' }),
      );
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: 'admin@example.com' },
      });
      expect(createdUserData(prisma).email).toBe('admin@example.com');
    });

    it('writes a user.registered audit entry without secrets', async () => {
      const prisma = makePrisma();
      await seed(prisma);
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: {
          eventType: 'user.registered',
          result: 'success',
          actorType: 'system',
          targetType: 'user',
          targetId: 'user-new',
          metadata: { source: 'seed', role: 'superadmin' },
        },
      });
      expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(
        SEED_PASSWORD,
      );
    });

    it.each([
      ['email unset', { SEED_SUPERADMIN_EMAIL: undefined }],
      ['password unset', { SEED_SUPERADMIN_PASSWORD: undefined }],
      [
        'both unset',
        {
          SEED_SUPERADMIN_EMAIL: undefined,
          SEED_SUPERADMIN_PASSWORD: undefined,
        },
      ],
      ['email empty', { SEED_SUPERADMIN_EMAIL: '' }],
    ])('skips the superadmin when %s', async (_label, overrides) => {
      const prisma = makePrisma();
      const { result, lines } = await seed(prisma, makeEnv(overrides));
      expect(result.superadmin).toBe('skipped');
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(lines.some((line) => line.includes('no superadmin created'))).toBe(
        true,
      );
    });

    it('leaves an existing superadmin unchanged (password NOT reset)', async () => {
      const prisma = makePrisma({
        policy: existingPolicyRow(),
        user: {
          id: 'u1',
          email: 'admin@example.com',
          role: 'superadmin',
          passwordHash: '$argon2id$old',
        },
      });
      const { result, lines } = await seed(prisma);
      expect(result).toEqual({ policy: 'exists', superadmin: 'exists' });
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(lines).toContain(
        'Seed: superadmin already exists (left unchanged; password NOT reset).',
      );
    });

    it('leaves an existing NON-superadmin with that email unchanged (no privilege escalation)', async () => {
      const prisma = makePrisma({
        policy: existingPolicyRow(),
        user: { id: 'u2', email: 'admin@example.com', role: 'user' },
      });
      const { result, lines } = await seed(prisma);
      expect(result.superadmin).toBe('exists');
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(
        lines.some((line) => line.includes('no silent privilege escalation')),
      ).toBe(true);
    });

    it('does not check the password policy for an existing user (weak env password is ignored)', async () => {
      const prisma = makePrisma({ user: { id: 'u1', role: 'superadmin' } });
      await expect(
        seed(prisma, makeEnv({ SEED_SUPERADMIN_PASSWORD: 'weak' })),
      ).resolves.toMatchObject({
        result: { superadmin: 'exists' },
      });
    });
  });

  describe('weak SEED_SUPERADMIN_PASSWORD', () => {
    async function seedError(
      prisma: FakePrisma,
      password: string,
      lines: string[] = [],
    ): Promise<SeedError> {
      try {
        await runSeed(
          prisma as never,
          makeEnv({ SEED_SUPERADMIN_PASSWORD: password }),
          (line) => lines.push(line),
        );
      } catch (error) {
        expect(error).toBeInstanceOf(SeedError);
        return error as SeedError;
      }
      throw new Error('expected a SeedError');
    }

    it.each([
      ['too_short', 'Sh0rt!pw'],
      ['common_password', 'Password1234'],
      ['repetitive_or_sequential', 'qwertyuiopas'],
      ['contains_personal_info', 'Admin@2024!!'],
    ])(
      'names the broken rule (%s) and never the password',
      async (rule, password) => {
        const prisma = makePrisma();
        const lines: string[] = [];
        const error = await seedError(prisma, password, lines);
        expect(error.message).toContain(
          'SEED_SUPERADMIN_PASSWORD does not meet the password policy',
        );
        expect(error.message).toContain(rule);
        expect(error.message).not.toContain(password);
        expect(lines.join('\n')).not.toContain(password);
        expect(prisma.user.create).not.toHaveBeenCalled();
        expect(prisma.auditLog.create).not.toHaveBeenCalled();
      },
    );

    it('SEED_SUPERADMIN_SKIP_POLICY=true (dev) seeds a policy-breaking password with a warning, never logging it', async () => {
      const prisma = makePrisma();
      const lines: string[] = [];
      const result = await runSeed(
        prisma as never,
        makeEnv({
          SEED_SUPERADMIN_PASSWORD: 'Abc@123',
          SEED_SUPERADMIN_SKIP_POLICY: true,
          NODE_ENV: 'development',
        }),
        (line) => lines.push(line),
      );
      expect(result.superadmin).toBe('created');
      const output = lines.join('\n');
      expect(output).toContain('SEED_SUPERADMIN_SKIP_POLICY=true');
      expect(output).toContain('too_short');
      expect(output).not.toContain('Abc@123');
      expect(JSON.stringify(prisma.user.create.mock.calls)).not.toContain(
        'Abc@123',
      );
    });

    it('SEED_SUPERADMIN_SKIP_POLICY is ignored in production (still refuses)', async () => {
      const prisma = makePrisma();
      await expect(
        runSeed(
          prisma as never,
          makeEnv({
            SEED_SUPERADMIN_PASSWORD: 'Abc@123',
            SEED_SUPERADMIN_SKIP_POLICY: true,
            NODE_ENV: 'production',
          }),
          () => undefined,
        ),
      ).rejects.toBeInstanceOf(SeedError);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('lists several broken rules', async () => {
      const error = await seedError(makePrisma(), 'aaaaaaaaaaaa');
      expect(error.message).toContain('common_password');
      expect(error.message).toContain('repetitive_or_sequential');
    });

    it('uses the password policy stored in the existing row (stricter minimum)', async () => {
      const prisma = makePrisma({
        policy: existingPolicyRow({
          passwordPolicy: { minLength: 40, maxLength: 128, blocklist: true },
        }),
      });
      const error = await seedError(prisma, SEED_PASSWORD);
      expect(error.message).toContain('too_short');
      expect(error.message).not.toContain(SEED_PASSWORD);
    });

    it('falls back to the default password policy when the stored one is invalid', async () => {
      const prisma = makePrisma({
        policy: existingPolicyRow({ passwordPolicy: { minLength: 1 } }),
      });
      const error = await seedError(prisma, 'Sh0rt!pw');
      expect(error.message).toContain('too_short');
    });
  });

  it('never passes the password to the log callback (any path)', async () => {
    const log = vi.fn();
    const runs: [FakePrisma, SeedEnv][] = [
      [makePrisma(), makeEnv()],
      [makePrisma({ user: { id: 'u1', role: 'superadmin' } }), makeEnv()],
      [makePrisma({ user: { id: 'u2', role: 'user' } }), makeEnv()],
      [makePrisma(), makeEnv({ SEED_SUPERADMIN_EMAIL: undefined })],
    ];
    for (const [prisma, env] of runs) await runSeed(prisma as never, env, log);
    await expect(
      runSeed(
        makePrisma() as never,
        makeEnv({ SEED_SUPERADMIN_PASSWORD: 'password1234' }),
        log,
      ),
    ).rejects.toBeInstanceOf(SeedError);

    expect(log).toHaveBeenCalled();
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain(SEED_PASSWORD);
    expect(logged).not.toContain('password1234');
    expect(logged).not.toContain(PEPPER);
  });

  it('propagates database errors', async () => {
    const prisma = makePrisma();
    prisma.securityPolicy.findFirst.mockRejectedValueOnce(
      new Error('connection refused'),
    );
    await expect(seed(prisma)).rejects.toThrow('connection refused');
  });
});
