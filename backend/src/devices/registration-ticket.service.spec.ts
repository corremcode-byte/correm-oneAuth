import type { Redis } from 'ioredis';
import { sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { RegistrationTicketService } from './registration-ticket.service.js';

/** Tiny in-memory stand-in for the three ioredis calls used (SET EX, GET, GETDEL) with TTL. */
function fakeRedis() {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = store.get(key);
    if (entry && entry.expiresAt <= Date.now()) store.delete(key);
    return store.get(key);
  };
  const redis = {
    set: vi.fn((key: string, value: string, _ex: 'EX', seconds: number) => {
      store.set(key, { value, expiresAt: Date.now() + seconds * 1000 });
      return Promise.resolve('OK');
    }),
    get: vi.fn((key: string) => Promise.resolve(live(key)?.value ?? null)),
    getdel: vi.fn((key: string) => {
      const value = live(key)?.value ?? null;
      store.delete(key);
      return Promise.resolve(value);
    }),
  };
  return { redis, store };
}

const TTL = 300;

function setup() {
  const { redis, store } = fakeRedis();
  const config = {
    get: (k: string) => ({ REGISTRATION_TICKET_TTL_SECONDS: TTL })[k],
  };
  const service = new RegistrationTicketService(
    redis as unknown as Redis,
    config as never,
  );
  return { service, redis, store };
}

describe('RegistrationTicketService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('issue returns an opaque 256-bit ticket, a nonce and the TTL', async () => {
    const { service } = setup();
    const issued = await service.issue('user-1', 'first_device');
    expect(issued.registrationTicket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.nonce).not.toBe(issued.registrationTicket);
    expect(issued.expiresIn).toBe(TTL);
  });

  it('stores only the SHA-256 of the ticket as the key, with EX = TTL, never the raw ticket', async () => {
    const { service, redis, store } = setup();
    const issued = await service.issue('user-1', 'recovery');
    expect(redis.set).toHaveBeenCalledWith(
      `regticket:${sha256(issued.registrationTicket)}`,
      expect.any(String),
      'EX',
      TTL,
    );
    expect(store.size).toBe(1);
    const [key, entry] = [...store.entries()][0] ?? [];
    const value = entry?.value;
    expect(key).not.toContain(issued.registrationTicket);
    expect(value).not.toContain(issued.registrationTicket);
    expect(JSON.parse(value as string)).toEqual({
      userId: 'user-1',
      nonce: issued.nonce,
      purpose: 'recovery',
    });
  });

  it('issues a different ticket every time', async () => {
    const { service } = setup();
    const a = await service.issue('u', 'first_device');
    const b = await service.issue('u', 'first_device');
    expect(a.registrationTicket).not.toBe(b.registrationTicket);
    expect(a.nonce).not.toBe(b.nonce);
  });

  it('peek returns the ticket without consuming it', async () => {
    const { service } = setup();
    const issued = await service.issue('user-1', 'first_device');
    const expected = {
      userId: 'user-1',
      nonce: issued.nonce,
      purpose: 'first_device',
    };
    await expect(service.peek(issued.registrationTicket)).resolves.toEqual(
      expected,
    );
    await expect(service.peek(issued.registrationTicket)).resolves.toEqual(
      expected,
    );
    await expect(service.consume(issued.registrationTicket)).resolves.toBe(
      true,
    );
  });

  it('Phase 5: extra fields (recoveryMethod) are stored and returned by peek', async () => {
    const { service } = setup();
    const issued = await service.issue('user-1', 'recovery', {
      recoveryMethod: 'assisted',
    });
    await expect(
      service.peek(issued.registrationTicket),
    ).resolves.toMatchObject({
      userId: 'user-1',
      purpose: 'recovery',
      recoveryMethod: 'assisted',
    });
  });

  it('Phase 5: without extra fields no recoveryMethod is stored', async () => {
    const { service } = setup();
    const issued = await service.issue('user-1', 'recovery');
    const ticket = await service.peek(issued.registrationTicket);
    expect(ticket).not.toBeNull();
    expect(ticket).not.toHaveProperty('recoveryMethod');
  });

  it("peek returns the stored purpose as-is (purpose checks are the caller's job)", async () => {
    const { service } = setup();
    const issued = await service.issue('user-1', 'recovery');
    await expect(
      service.peek(issued.registrationTicket),
    ).resolves.toMatchObject({ purpose: 'recovery' });
  });

  it('consume is single use (GETDEL): the second consume and later peeks fail', async () => {
    const { service, redis } = setup();
    const issued = await service.issue('user-1', 'first_device');
    await expect(service.consume(issued.registrationTicket)).resolves.toBe(
      true,
    );
    await expect(service.consume(issued.registrationTicket)).resolves.toBe(
      false,
    );
    await expect(service.peek(issued.registrationTicket)).resolves.toBeNull();
    expect(redis.getdel).toHaveBeenCalledWith(
      `regticket:${sha256(issued.registrationTicket)}`,
    );
  });

  it('two concurrent consumes: exactly one wins', async () => {
    const { service } = setup();
    const issued = await service.issue('user-1', 'first_device');
    const results = await Promise.all([
      service.consume(issued.registrationTicket),
      service.consume(issued.registrationTicket),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('a corrupt stored entry peeks as null instead of throwing', async () => {
    const { service, store } = setup();
    const issued = await service.issue('user-1', 'first_device');
    store.set(`regticket:${sha256(issued.registrationTicket)}`, {
      value: '{not json',
      expiresAt: Date.now() + 60_000,
    });
    await expect(service.peek(issued.registrationTicket)).resolves.toBeNull();
  });

  it('an unknown ticket peeks as null and does not consume', async () => {
    const { service } = setup();
    const unknown = 'A'.repeat(43);
    await expect(service.peek(unknown)).resolves.toBeNull();
    await expect(service.consume(unknown)).resolves.toBe(false);
  });

  it('a malformed ticket is rejected by peek without touching Redis', async () => {
    const { service, redis } = setup();
    await expect(service.peek('short')).resolves.toBeNull();
    await expect(service.peek(`${'A'.repeat(42)}!`)).resolves.toBeNull();
    await expect(service.peek('A'.repeat(44))).resolves.toBeNull();
    expect(redis.get).not.toHaveBeenCalled();
  });

  it('an expired ticket peeks as null and cannot be consumed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    const { service } = setup();
    const issued = await service.issue('user-1', 'first_device');
    vi.setSystemTime(new Date(Date.now() + TTL * 1000 - 1));
    await expect(
      service.peek(issued.registrationTicket),
    ).resolves.not.toBeNull();
    vi.setSystemTime(new Date(Date.now() + 1));
    await expect(service.peek(issued.registrationTicket)).resolves.toBeNull();
    await expect(service.consume(issued.registrationTicket)).resolves.toBe(
      false,
    );
  });

  it('maps Redis failures to 503 SERVICE_UNAVAILABLE on issue / peek / consume', async () => {
    const { service, redis } = setup();
    const down = () => Promise.reject(new Error('ECONNREFUSED'));
    redis.set.mockImplementation(down);
    redis.get.mockImplementation(down);
    redis.getdel.mockImplementation(down);
    for (const call of [
      () => service.issue('u', 'first_device'),
      () => service.peek('A'.repeat(43)),
      () => service.consume('A'.repeat(43)),
    ]) {
      const error = await call().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).getStatus()).toBe(503);
      expect((error as ApiError).code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    }
  });
});
