import { uuidv7 } from './uuid.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function timestampOf(id: string): number {
  return Number.parseInt(id.replace(/-/g, '').slice(0, 12), 16);
}

describe('uuidv7', () => {
  it('has the canonical format, version 7 and RFC variant', () => {
    for (let i = 0; i < 100; i += 1) {
      const id = uuidv7();
      expect(id).toMatch(UUID);
      expect(id[14]).toBe('7');
      expect(['8', '9', 'a', 'b']).toContain(id[19]);
    }
  });

  it('embeds the given millisecond timestamp', () => {
    const now = Date.UTC(2026, 11, 7, 10, 0, 0, 123);
    expect(timestampOf(uuidv7(now))).toBe(now);
    expect(timestampOf(uuidv7(0))).toBe(0);
    expect(uuidv7(0).startsWith('00000000-0000-7')).toBe(true);
  });

  it('uses Date.now() by default', () => {
    const before = Date.now();
    const ts = timestampOf(uuidv7());
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(Date.now());
  });

  it('is time-ordered for increasing timestamps', () => {
    const base = 1_765_000_000_000;
    const ids = Array.from({ length: 50 }, (_, i) => uuidv7(base + i));
    expect([...ids].sort()).toEqual(ids);
  });

  it('is unique for the same timestamp', () => {
    const ids = new Set(
      Array.from({ length: 1000 }, () => uuidv7(1_765_000_000_000)),
    );
    expect(ids.size).toBe(1000);
  });
});
