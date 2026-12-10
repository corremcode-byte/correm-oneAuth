/**
 * Minimal CBOR decoder (RFC 8949) for Apple App Attest objects (Phase 7).
 * Supports unsigned / negative integers, byte strings, text strings, arrays,
 * maps (text or integer keys), false / true / null. Indefinite lengths,
 * tags and floats are refused (App Attest never uses them). Depth and size
 * limits protect against hostile input.
 */
export class CborError extends Error {}

export type CborValue =
  | number
  | Buffer
  | string
  | boolean
  | null
  | CborValue[]
  | Map<string | number, CborValue>;

const MAX_DEPTH = 16;
const MAX_ITEMS = 10_000;

export function decodeCbor(input: Buffer): CborValue {
  let pos = 0;
  let items = 0;

  const need = (n: number) => {
    if (pos + n > input.length) throw new CborError('unexpected end of data');
  };

  const readLength = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) {
      need(1);
      return input.readUInt8(pos++);
    }
    if (info === 25) {
      need(2);
      const v = input.readUInt16BE(pos);
      pos += 2;
      return v;
    }
    if (info === 26) {
      need(4);
      const v = input.readUInt32BE(pos);
      pos += 4;
      return v;
    }
    if (info === 27) {
      need(8);
      const v = input.readBigUInt64BE(pos);
      pos += 8;
      if (v > BigInt(Number.MAX_SAFE_INTEGER))
        throw new CborError('integer too large');
      return Number(v);
    }
    throw new CborError('indefinite or reserved length');
  };

  const item = (depth: number): CborValue => {
    if (depth > MAX_DEPTH) throw new CborError('nesting too deep');
    if ((items += 1) > MAX_ITEMS) throw new CborError('too many items');
    need(1);
    const head = input.readUInt8(pos++);
    const major = head >> 5;
    const info = head & 0x1f;
    switch (major) {
      case 0:
        return readLength(info);
      case 1:
        return -1 - readLength(info);
      case 2: {
        const len = readLength(info);
        need(len);
        const out = Buffer.from(input.subarray(pos, pos + len));
        pos += len;
        return out;
      }
      case 3: {
        const len = readLength(info);
        need(len);
        const out = input.toString('utf8', pos, pos + len);
        pos += len;
        return out;
      }
      case 4: {
        const len = readLength(info);
        const out: CborValue[] = [];
        for (let i = 0; i < len; i += 1) out.push(item(depth + 1));
        return out;
      }
      case 5: {
        const len = readLength(info);
        const out = new Map<string | number, CborValue>();
        for (let i = 0; i < len; i += 1) {
          const key = item(depth + 1);
          if (typeof key !== 'string' && typeof key !== 'number')
            throw new CborError('unsupported map key');
          out.set(key, item(depth + 1));
        }
        return out;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new CborError('unsupported simple value');
      default:
        throw new CborError('unsupported major type (tag)');
    }
  };

  const value = item(0);
  if (pos !== input.length) throw new CborError('trailing data');
  return value;
}

/** Test helper + fixtures: encodes the same subset. */
export function encodeCbor(value: CborValue): Buffer {
  const head = (major: number, n: number): Buffer => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
    if (n < 0x10000) {
      const b = Buffer.alloc(3);
      b[0] = (major << 5) | 25;
      b.writeUInt16BE(n, 1);
      return b;
    }
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  };
  if (value === null) return Buffer.from([0xf6]);
  if (value === true) return Buffer.from([0xf5]);
  if (value === false) return Buffer.from([0xf4]);
  if (typeof value === 'number')
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (Buffer.isBuffer(value))
    return Buffer.concat([head(2, value.length), value]);
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (Array.isArray(value))
    return Buffer.concat([head(4, value.length), ...value.map(encodeCbor)]);
  const parts: Buffer[] = [head(5, value.size)];
  for (const [k, v] of value) parts.push(encodeCbor(k), encodeCbor(v));
  return Buffer.concat(parts);
}
