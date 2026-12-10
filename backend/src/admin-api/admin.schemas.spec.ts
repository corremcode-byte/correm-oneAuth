import {
  auditQuerySchema,
  inviteUserSchema,
  listUsersQuerySchema,
  userIdParamSchema,
  userStatusSchema,
} from './admin.schemas.js';

const UUID = '0190a8e4-5b7c-7d3e-8f2a-1b2c3d4e5f60';

describe('admin schemas', () => {
  describe('inviteUserSchema', () => {
    it('defaults role to user and normalises the email', () => {
      expect(inviteUserSchema.parse({ email: ' Bob@Example.COM ' })).toEqual({
        email: 'bob@example.com',
        role: 'user',
      });
    });

    it('accepts superadmin and a trimmed name', () => {
      expect(
        inviteUserSchema.parse({
          email: 'b@example.com',
          name: ' Bob ',
          role: 'superadmin',
        }),
      ).toEqual({
        email: 'b@example.com',
        name: 'Bob',
        role: 'superadmin',
      });
    });

    it.each([
      ['unknown role', { email: 'b@example.com', role: 'admin' }],
      ['unknown field', { email: 'b@example.com', status: 'active' }],
      ['blank name', { email: 'b@example.com', name: '  ' }],
      ['long name', { email: 'b@example.com', name: 'n'.repeat(101) }],
      ['invalid email', { email: 'bob' }],
      ['SQL injection email', { email: "x'; DROP TABLE users;--" }],
      ['missing email', {}],
    ])('rejects %s', (_label, body) => {
      expect(inviteUserSchema.safeParse(body).success).toBe(false);
    });
  });

  describe('listUsersQuerySchema', () => {
    it('defaults limit to 20 and coerces query-string numbers', () => {
      expect(listUsersQuerySchema.parse({})).toEqual({ limit: 20 });
      expect(listUsersQuerySchema.parse({ limit: '50' }).limit).toBe(50);
    });

    it('trims q and accepts the filters', () => {
      expect(
        listUsersQuerySchema.parse({
          q: '  Alice ',
          status: 'locked',
          role: 'user',
          cursor: UUID,
        }),
      ).toEqual({
        q: 'Alice',
        status: 'locked',
        role: 'user',
        cursor: UUID,
        limit: 20,
      });
    });

    it.each([
      ['limit 0', { limit: '0' }],
      ['limit 101', { limit: '101' }],
      ['fractional limit', { limit: '2.5' }],
      ['non-numeric limit', { limit: 'abc' }],
      ['non-uuid cursor', { cursor: '123' }],
      ['unknown status', { status: 'banned' }],
      ['blank q', { q: '   ' }],
      ['too long q', { q: 'q'.repeat(255) }],
      ['unknown param', { sort: 'email' }],
    ])('rejects %s', (_label, query) => {
      expect(listUsersQuerySchema.safeParse(query).success).toBe(false);
    });
  });

  describe('userIdParamSchema / userStatusSchema', () => {
    it('id must be a UUID', () => {
      expect(userIdParamSchema.safeParse({ id: UUID }).success).toBe(true);
      expect(userIdParamSchema.safeParse({ id: '1' }).success).toBe(false);
      expect(userIdParamSchema.safeParse({ id: "1' OR '1'='1" }).success).toBe(
        false,
      );
    });

    it('action must be disable | enable | unlock', () => {
      for (const action of ['disable', 'enable', 'unlock'])
        expect(userStatusSchema.parse({ action })).toEqual({ action });
      expect(userStatusSchema.safeParse({ action: 'delete' }).success).toBe(
        false,
      );
      expect(
        userStatusSchema.safeParse({ action: 'disable', reason: 'x' }).success,
      ).toBe(false);
    });
  });

  describe('auditQuerySchema', () => {
    it('accepts a full valid query', () => {
      const parsed = auditQuerySchema.parse({
        eventType: 'auth.login.failure',
        actorId: UUID,
        targetId: UUID,
        result: 'failure',
        from: '2026-12-01T00:00:00Z',
        to: '2026-12-07T10:00:00+05:30',
        cursor: 'c'.repeat(20),
        limit: '10',
      });
      expect(parsed.limit).toBe(10);
      expect(parsed.eventType).toBe('auth.login.failure');
    });

    it.each([
      ['eventType without dot', { eventType: 'login' }],
      ['eventType with capitals', { eventType: 'Auth.Login' }],
      ['eventType with SQL', { eventType: "auth.login'--" }],
      ['eventType too long', { eventType: `a.${'b'.repeat(63)}` }],
      ['non-ISO from', { from: '07/12/2026' }],
      ['unknown result', { result: 'ok' }],
      ['short cursor', { cursor: 'abc' }],
      ['unknown param', { sort: 'occurredAt' }],
      ['non-uuid userId', { userId: 'alice' }],
      ['non-uuid deviceId', { deviceId: '1' }],
      ['not an IP', { ip: '999.1.1.1' }],
      ['IP with SQL', { ip: "1.1.1.1' OR '1'='1" }],
    ])('rejects %s', (_label, query) => {
      expect(auditQuerySchema.safeParse(query).success).toBe(false);
    });

    it('Phase 6: accepts userId, deviceId and IPv4 / IPv6 filters', () => {
      for (const ip of ['185.220.101.44', '2001:db8::1']) {
        expect(
          auditQuerySchema.safeParse({ userId: UUID, deviceId: UUID, ip })
            .success,
        ).toBe(true);
      }
    });
  });
});
