import { X509Certificate } from 'node:crypto';
import {
  androidAttestationChain,
  keyDescription,
  makeCaChain,
  newKey,
} from '../../test/support/test-pki.js';
import {
  AttestationStatusList,
  maxAgeSeconds,
  parseStatusList,
  serialKey,
} from './attestation-status-list.js';

function response(body: unknown, init: { status?: number; cacheControl?: string } = {}): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, {
    status: init.status ?? 200,
    headers: init.cacheControl ? { 'cache-control': init.cacheControl } : {},
  });
}

/** Resolved fetch mock value (no `async` without `await`). */
function respond(...args: Parameters<typeof response>): Promise<Response> {
  return Promise.resolve(response(...args));
}

function list(fetchImpl: typeof fetch, now: { t: number }, extra: { timeoutMs?: number; maxBytes?: number } = {}) {
  return new AttestationStatusList({ url: 'https://status.test/list', fetch: fetchImpl, now: () => now.t, ...extra });
}

describe('status list parsing', () => {
  it('maps Node serials (upper case, leading zeros) to list keys; all-digit serials stay hex', () => {
    expect(serialKey('00AB12')).toBe('ab12');
    expect(serialKey('0F92009E853B6B045')).toBe('f92009e853b6b045');
    // An all-digit key in the list is a HEX string (docs): 0x1234 -> "1234".
    expect(serialKey('1234')).toBe('1234');
    expect(serialKey('00')).toBe('0');
  });

  it('keeps REVOKED / SUSPENDED entries, ignores malformed ones', () => {
    const entries = parseStatusList({
      entries: {
        '2c8cdddfd5e03bfc': { status: 'REVOKED', reason: 'KEY_COMPROMISE', expires: '2020-11-13' },
        c35747a084470c3135aeefe2b8d40cd6: { status: 'SUSPENDED' },
        '1234': { status: 'REVOKED', reason: 'SOFTWARE_FLAW' },
        UPPER: { status: 'REVOKED' },
        abc: { status: 'VALID' },
        def: 'nope',
      },
    });
    expect([...entries.keys()].sort()).toEqual(['1234', '2c8cdddfd5e03bfc', 'c35747a084470c3135aeefe2b8d40cd6']);
    expect(entries.get('2c8cdddfd5e03bfc')).toEqual({ status: 'REVOKED', reason: 'KEY_COMPROMISE', expires: '2020-11-13' });
    expect(() => parseStatusList({})).toThrow('no entries');
    expect(() => parseStatusList(null)).toThrow();
  });

  it('reads max-age from Cache-Control', () => {
    expect(maxAgeSeconds('public, max-age=3600')).toBe(3600);
    expect(maxAgeSeconds('no-cache')).toBeNull();
    expect(maxAgeSeconds(null)).toBeNull();
  });
});

describe('AttestationStatusList', () => {
  it('finds a revoked serial; caches per max-age; refreshes after it', async () => {
    const now = { t: 1_000_000 };
    const fetchImpl = vi.fn(() => respond({ entries: { ab12: { status: 'REVOKED' } } }, { cacheControl: 'max-age=600' }));
    const statusList = list(fetchImpl, now);
    expect(await statusList.check(['00AB12', '77'])).toEqual({ state: 'revoked', serials: ['00AB12'], stale: false });
    expect(await statusList.check(['77'])).toEqual({ state: 'ok', stale: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now.t += 601_000;
    await statusList.check(['77']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('caps the cache at 24 h and defaults to 1 h without Cache-Control', async () => {
    const now = { t: 0 };
    const fetchImpl = vi.fn(() => respond({ entries: {} }, { cacheControl: 'max-age=999999' }));
    const capped = list(fetchImpl, now);
    await capped.check([]);
    now.t += 24 * 3600 * 1000 - 1;
    await capped.check([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now.t += 2;
    await capped.check([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const plainFetch = vi.fn(() => respond({ entries: {} }));
    const t2 = { t: 0 };
    const plain = list(plainFetch, t2);
    await plain.check([]);
    t2.t += 3600 * 1000 + 1;
    await plain.check([]);
    expect(plainFetch).toHaveBeenCalledTimes(2);
  });

  it('uses a stale copy (marked stale) when the refresh fails, up to 7 days, then unavailable', async () => {
    const now = { t: 0 };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response({ entries: { ab: { status: 'REVOKED' } } }, { cacheControl: 'max-age=60' }))
      .mockRejectedValue(new TypeError('network down'));
    const statusList = list(fetchImpl, now);
    await statusList.check([]);
    now.t += 2 * 24 * 3600 * 1000;
    expect(await statusList.check(['ab'])).toEqual({ state: 'revoked', serials: ['ab'], stale: true });
    now.t += 6 * 24 * 3600 * 1000;
    expect(await statusList.check(['ab'])).toEqual({ state: 'unavailable' });
  });

  it('never fetched + network / HTTP / JSON / size errors: unavailable, with a retry back-off', async () => {
    const now = { t: 0 };
    for (const failing of [
      vi.fn().mockRejectedValue(new TypeError('offline')),
      vi.fn().mockResolvedValue(response('oops', { status: 503 })),
      vi.fn().mockResolvedValue(response('{not json')),
      vi.fn().mockResolvedValue(response({ entries: { ['a'.repeat(50)]: { status: 'REVOKED' } } })),
    ]) {
      const statusList = list(failing, now, { maxBytes: 40 });
      expect(await statusList.check(['ab'])).toEqual({ state: 'unavailable' });
      await statusList.check(['ab']); // within the back-off: no second request
      expect(failing).toHaveBeenCalledTimes(1);
    }
  });

  it('times out a hanging request', async () => {
    const now = { t: 0 };
    const hanging = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const statusList = list(hanging as unknown as typeof fetch, now, { timeoutMs: 20 });
    expect(await statusList.check([])).toEqual({ state: 'unavailable' });
  });

  it('one request for concurrent checks', async () => {
    const now = { t: 0 };
    const fetchImpl = vi.fn(() => respond({ entries: {} }));
    const statusList = list(fetchImpl, now);
    await Promise.all([statusList.check([]), statusList.check([]), statusList.check([])]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('checkChain checks EVERY certificate (leaf, intermediate, root) of a real chain', async () => {
    const chain = makeCaChain();
    const certs = androidAttestationChain({ chain, deviceKey: newKey(), description: keyDescription({ challenge: Buffer.from('n') }) });
    const serials = certs.map((c) => serialKey(new X509Certificate(Buffer.from(c, 'base64')).serialNumber));
    for (const [i, serial] of serials.entries()) {
      const now = { t: 0 };
      const fetchImpl = vi.fn(() => respond({ entries: { [serial]: { status: 'REVOKED' } } }));
      const result = await list(fetchImpl, now).checkChain(certs);
      expect(result.state).toBe('revoked');
      expect(result.state === 'revoked' && result.serials.map(serialKey)).toEqual([serials[i]]);
    }
    const clean = await list(vi.fn(() => respond({ entries: {} })), { t: 0 }).checkChain(certs);
    expect(clean).toEqual({ state: 'ok', stale: false });
  });
});
