/**
 * Minimal DER (ASN.1) reader for attestation certificates (Phase 7).
 * Only what the verifiers need: TLV walking, SEQUENCE / SET children,
 * context tags, INTEGER, ENUMERATED, BOOLEAN, OCTET STRING, OID.
 * Every read is bounds-checked; malformed input throws DerError.
 */
export class DerError extends Error {}

export interface Tlv {
  /** Full identifier octet (class + constructed bit + tag number < 31). */
  tag: number;
  /** Tag class: 0 universal, 1 application, 2 context, 3 private. */
  cls: number;
  constructed: boolean;
  /** Tag number (supports high-tag-number form, e.g. [704]). */
  number: number;
  /** Value bytes. */
  value: Buffer;
  /** Whole element (header + value). */
  raw: Buffer;
  /** Offset right after this element in the parent buffer. */
  end: number;
}

/** Reads one TLV at `offset`. */
export function readTlv(buf: Buffer, offset = 0): Tlv {
  if (offset >= buf.length) throw new DerError('unexpected end of data');
  const first = buf[offset] as number;
  let pos = offset + 1;
  const cls = first >> 6;
  const constructed = (first & 0x20) !== 0;
  let number = first & 0x1f;
  if (number === 0x1f) {
    // High-tag-number form: base-128, last byte has the top bit clear.
    number = 0;
    for (let i = 0; ; i += 1) {
      if (pos >= buf.length || i > 4) throw new DerError('bad tag');
      const b = buf[pos] as number;
      pos += 1;
      number = number * 128 + (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
  }
  if (pos >= buf.length) throw new DerError('missing length');
  let length = buf[pos] as number;
  pos += 1;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4) throw new DerError('unsupported length');
    if (pos + count > buf.length) throw new DerError('truncated length');
    length = 0;
    for (let i = 0; i < count; i += 1)
      length = length * 256 + (buf[pos + i] as number);
    pos += count;
  }
  const end = pos + length;
  if (end > buf.length) throw new DerError('value exceeds buffer');
  return {
    tag: first,
    cls,
    constructed,
    number,
    value: buf.subarray(pos, end),
    raw: buf.subarray(offset, end),
    end,
  };
}

/** Children of a constructed element. */
export function children(tlv: Tlv): Tlv[] {
  if (!tlv.constructed) throw new DerError('not a constructed element');
  const out: Tlv[] = [];
  let offset = 0;
  while (offset < tlv.value.length) {
    const child = readTlv(tlv.value, offset);
    out.push(child);
    offset = child.end;
  }
  return out;
}

export function expectUniversal(
  tlv: Tlv | undefined,
  number: number,
  what: string,
): Tlv {
  if (!tlv || tlv.cls !== 0 || tlv.number !== number)
    throw new DerError(`expected ${what}`);
  return tlv;
}

export const UNIVERSAL = {
  BOOLEAN: 1,
  INTEGER: 2,
  BIT_STRING: 3,
  OCTET_STRING: 4,
  OID: 6,
  ENUMERATED: 10,
  SEQUENCE: 16,
  SET: 17,
} as const;

/** INTEGER / ENUMERATED as a JS number (attestation values are small). */
export function readSmallInt(tlv: Tlv): number {
  if (tlv.value.length === 0 || tlv.value.length > 6)
    throw new DerError('integer out of range');
  let n = 0;
  for (const b of tlv.value) n = n * 256 + b;
  // Negative numbers never appear in the fields we read.
  if ((tlv.value[0] as number) & 0x80) throw new DerError('negative integer');
  return n;
}

export function readBoolean(tlv: Tlv): boolean {
  expectUniversal(tlv, UNIVERSAL.BOOLEAN, 'BOOLEAN');
  return tlv.value.length === 1 && tlv.value[0] !== 0;
}

/** OBJECT IDENTIFIER as dotted string. */
export function readOid(tlv: Tlv): string {
  expectUniversal(tlv, UNIVERSAL.OID, 'OID');
  const bytes = tlv.value;
  if (bytes.length === 0) throw new DerError('empty OID');
  const first = bytes[0] as number;
  const parts = [
    Math.min(2, Math.floor(first / 40)),
    first - Math.min(2, Math.floor(first / 40)) * 40,
  ];
  let value = 0;
  for (let i = 1; i < bytes.length; i += 1) {
    const b = bytes[i] as number;
    value = value * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join('.');
}

/**
 * Finds an X.509 v3 extension by OID in a DER certificate and returns the
 * extnValue OCTET STRING contents (or null when absent).
 * Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signature }
 * TBSCertificate: ... [3] EXPLICIT Extensions
 */
export function findExtension(certDer: Buffer, oid: string): Buffer | null {
  const cert = expectUniversal(
    readTlv(certDer),
    UNIVERSAL.SEQUENCE,
    'Certificate',
  );
  const tbs = expectUniversal(
    children(cert)[0],
    UNIVERSAL.SEQUENCE,
    'TBSCertificate',
  );
  for (const field of children(tbs)) {
    if (field.cls !== 2 || field.number !== 3) continue;
    const extensions = expectUniversal(
      children(field)[0],
      UNIVERSAL.SEQUENCE,
      'Extensions',
    );
    for (const ext of children(extensions)) {
      const parts = children(ext);
      if (readOid(parts[0] as Tlv) !== oid) continue;
      // [critical BOOLEAN] then extnValue OCTET STRING
      const value = parts[parts.length - 1];
      return expectUniversal(value, UNIVERSAL.OCTET_STRING, 'extnValue').value;
    }
  }
  return null;
}
