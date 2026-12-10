import { der } from '../../test/support/test-pki.js';
import { CborError, decodeCbor, encodeCbor } from './cbor.js';
import {
  children,
  DerError,
  readBoolean,
  readOid,
  readSmallInt,
  readTlv,
} from './der.js';

describe('DER reader', () => {
  it('reads SEQUENCE children, INTEGER, BOOLEAN and OID', () => {
    const buf = der.seq(
      der.int(300),
      der.bool(true),
      der.oid('1.3.6.1.4.1.11129.2.1.17'),
    );
    const [n, b, o] = children(readTlv(buf));
    expect(readSmallInt(n!)).toBe(300);
    expect(readBoolean(b!)).toBe(true);
    expect(readOid(o!)).toBe('1.3.6.1.4.1.11129.2.1.17');
  });

  it('reads high tag numbers such as [704] and long lengths', () => {
    const big = Buffer.alloc(300, 1);
    const tlv = readTlv(der.explicit(704, der.octet(big)));
    expect(tlv.cls).toBe(2);
    expect(tlv.number).toBe(704);
    expect(children(tlv)[0]!.value.length).toBe(300);
  });

  it('rejects truncated, oversized and malformed input', () => {
    expect(() => readTlv(Buffer.from([0x30]))).toThrow(DerError);
    expect(() => readTlv(Buffer.from([0x30, 0x05, 0x01]))).toThrow(DerError);
    expect(() => readTlv(Buffer.from([0x30, 0x85, 1, 1, 1, 1, 1]))).toThrow(
      DerError,
    );
    expect(() => readTlv(Buffer.alloc(0))).toThrow(DerError);
    expect(() => children(readTlv(der.int(1)))).toThrow(DerError);
    expect(() =>
      readSmallInt(readTlv(Buffer.from([0x02, 0x01, 0xff]))),
    ).toThrow(DerError);
  });
});

describe('CBOR decoder', () => {
  it('round-trips the App Attest subset', () => {
    const value = new Map<string | number, Parameters<typeof encodeCbor>[0]>([
      ['fmt', 'apple-appattest'],
      ['n', -7],
      ['big', 70_000],
      ['flags', [true, false, null]],
      ['bytes', Buffer.from([1, 2, 3])],
      [1, 2],
    ]);
    expect(decodeCbor(encodeCbor(value))).toEqual(value);
  });

  it('refuses tags, floats, indefinite lengths, trailing data and truncation', () => {
    expect(() => decodeCbor(Buffer.from([0xc0, 0x00]))).toThrow(CborError); // tag
    expect(() => decodeCbor(Buffer.from([0xf9, 0x00, 0x00]))).toThrow(
      CborError,
    ); // half float
    expect(() => decodeCbor(Buffer.from([0x9f, 0xff]))).toThrow(CborError); // indefinite array
    expect(() => decodeCbor(Buffer.from([0x01, 0x02]))).toThrow(CborError); // trailing
    expect(() => decodeCbor(Buffer.from([0x45, 0x01]))).toThrow(CborError); // truncated bytes
    expect(() => decodeCbor(Buffer.from([0xa1, 0x41, 0x00, 0x01]))).toThrow(
      CborError,
    ); // byte-string key
  });

  it('stops hostile nesting', () => {
    const deep = Buffer.concat([Buffer.alloc(40, 0x81), Buffer.from([0x00])]);
    expect(() => decodeCbor(deep)).toThrow(/too deep/);
  });
});
