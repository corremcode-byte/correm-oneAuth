import type { Request } from 'express';
import { requestContextFrom } from './request-context.js';

function req(partial: {
  ip?: string;
  id?: unknown;
  headers?: Record<string, unknown>;
}): Request {
  return { headers: {}, ...partial } as unknown as Request;
}

describe('requestContextFrom', () => {
  it('extracts ip, request id and user agent', () => {
    expect(
      requestContextFrom(
        req({
          ip: '203.0.113.7',
          id: 'abc-12345',
          headers: { 'user-agent': 'Mobile/1.0' },
        }),
      ),
    ).toEqual({
      ip: '203.0.113.7',
      requestId: 'abc-12345',
      userAgent: 'Mobile/1.0',
    });
  });

  it('accepts IPv6 addresses', () => {
    expect(requestContextFrom(req({ ip: '::1' })).ip).toBe('::1');
  });

  it('drops invalid or missing ips', () => {
    expect(requestContextFrom(req({ ip: 'not-an-ip' })).ip).toBeNull();
    expect(requestContextFrom(req({})).ip).toBeNull();
    expect(requestContextFrom(req({ ip: '' })).ip).toBeNull();
  });

  it('returns null for a non-string request id and a missing user agent', () => {
    const ctx = requestContextFrom(req({ id: 42 }));
    expect(ctx.requestId).toBeNull();
    expect(ctx.userAgent).toBeNull();
  });

  it('truncates the user agent to 256 chars', () => {
    const ctx = requestContextFrom(
      req({ headers: { 'user-agent': 'x'.repeat(1000) } }),
    );
    expect(ctx.userAgent).toHaveLength(256);
  });
});
