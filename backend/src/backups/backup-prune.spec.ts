import { pruneBackupVersions } from './backup-prune.js';

describe('pruneBackupVersions', () => {
  it('runs one ranked DELETE with the keep value as a bound parameter', async () => {
    const prisma = { $executeRaw: vi.fn().mockResolvedValue(3) };
    expect(await pruneBackupVersions(prisma as never, 5)).toBe(3);
    const [strings, keep] = prisma.$executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      number,
    ];
    expect(strings.join('?')).toContain('row_number() OVER (PARTITION BY user_id ORDER BY version DESC)');
    expect(keep).toBe(5);
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses keep=%s (would delete everything)', async (keep) => {
    const prisma = { $executeRaw: vi.fn() };
    await expect(pruneBackupVersions(prisma as never, keep)).rejects.toThrow(RangeError);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
