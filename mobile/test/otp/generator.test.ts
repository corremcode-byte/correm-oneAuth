/**
 * @jest-environment node
 */
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { Base32DecodeError, decodeBase32, encodeBase32 } from '../../src/otp/base32';
import { formatCode, hotp, secondsRemaining, timeStep, totp } from '../../src/otp/generator';
import type { OtpAlgorithm, OtpDigits } from '../../src/otp/types';

const ascii = (s: string) => new TextEncoder().encode(s);

describe('RFC 4226 Appendix D (HOTP, SHA-1, 6 digits)', () => {
  const secret = ascii('12345678901234567890');
  const expected = [
    '755224', '287082', '359152', '969429', '338314',
    '254676', '287922', '162583', '399871', '520489',
  ];
  it.each(expected.map((code, counter) => [counter, code]))('counter %i -> %s', (counter, code) => {
    expect(hotp(secret, counter as number, 'SHA1', 6)).toBe(code);
  });
});

describe('RFC 6238 Appendix B (TOTP, 8 digits, period 30)', () => {
  const seeds: Record<OtpAlgorithm, Uint8Array> = {
    SHA1: ascii('12345678901234567890'),
    SHA256: ascii('12345678901234567890123456789012'),
    SHA512: ascii('1234567890123456789012345678901234567890123456789012345678901234'),
  };
  const vectors: [number, string, OtpAlgorithm][] = [
    [59, '94287082', 'SHA1'],
    [59, '46119246', 'SHA256'],
    [59, '90693936', 'SHA512'],
    [1111111109, '07081804', 'SHA1'],
    [1111111109, '68084774', 'SHA256'],
    [1111111109, '25091201', 'SHA512'],
    [1111111111, '14050471', 'SHA1'],
    [1111111111, '67062674', 'SHA256'],
    [1111111111, '99943326', 'SHA512'],
    [1234567890, '89005924', 'SHA1'],
    [1234567890, '91819424', 'SHA256'],
    [1234567890, '93441116', 'SHA512'],
    [2000000000, '69279037', 'SHA1'],
    [2000000000, '90698825', 'SHA256'],
    [2000000000, '38618901', 'SHA512'],
    [20000000000, '65353130', 'SHA1'],
    [20000000000, '77737706', 'SHA256'],
    [20000000000, '47863826', 'SHA512'],
  ];
  it.each(vectors)('T=%i -> %s (%s, 8 digits)', (seconds, code, algorithm) => {
    expect(totp(seeds[algorithm], seconds * 1000, 30, algorithm, 8)).toBe(code);
  });
  it.each(vectors)('T=%i (%s) 6 digits = last 6 of the 8-digit code', (seconds, code, algorithm) => {
    expect(totp(seeds[algorithm], seconds * 1000, 30, algorithm, 6)).toBe(code.slice(2));
  });
});

/** Independent reference: node:crypto HMAC + RFC 4226 truncation. */
function referenceHotp(secret: Buffer, counter: number, algorithm: OtpAlgorithm, digits: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm.toLowerCase(), secret).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 10 ** digits).padStart(digits, '0');
}

describe('interop: 1000 random secrets / times vs a node:crypto reference', () => {
  it('matches for SHA1/256/512, 6/8 digits, periods 15..120', () => {
    const algorithms: OtpAlgorithm[] = ['SHA1', 'SHA256', 'SHA512'];
    for (let i = 0; i < 1000; i += 1) {
      const secret = randomBytes(randomInt(10, 65));
      const algorithm = algorithms[i % 3]!;
      const digits: OtpDigits = i % 2 === 0 ? 6 : 8;
      const period = randomInt(15, 121);
      const nowMs = randomInt(0, 2 ** 40);
      const expected = referenceHotp(secret, Math.floor(nowMs / 1000 / period), algorithm, digits);
      // Through base32 too, exactly as the vault stores secrets.
      const decoded = decodeBase32(encodeBase32(new Uint8Array(secret)));
      expect(totp(decoded, nowMs, period, algorithm, digits)).toBe(expected);
    }
  });
});

describe('helpers', () => {
  it('timeStep / secondsRemaining', () => {
    expect(timeStep(59_000, 30)).toBe(1);
    expect(secondsRemaining(60_000, 30)).toBe(30);
    expect(secondsRemaining(89_999, 30)).toBe(1);
    expect(secondsRemaining(75_000, 60)).toBe(45);
  });

  it('formatCode groups digits', () => {
    expect(formatCode('482913')).toBe('482 913');
    expect(formatCode('48291373')).toBe('4829 1373');
  });

  it('hotp rejects an invalid counter', () => {
    expect(() => hotp(ascii('12345678901234567890'), -1)).toThrow(RangeError);
    expect(() => hotp(ascii('12345678901234567890'), 1.5)).toThrow(RangeError);
  });
});

describe('base32 (RFC 4648 section 10 vectors)', () => {
  it.each([
    ['f', 'MY======'],
    ['fo', 'MZXQ===='],
    ['foo', 'MZXW6==='],
    ['foob', 'MZXW6YQ='],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI======'],
  ])('%s <-> %s', (plain, encoded) => {
    expect(new TextDecoder().decode(decodeBase32(encoded))).toBe(plain);
    expect(encodeBase32(ascii(plain))).toBe(encoded.replace(/=+$/, ''));
  });

  it('accepts valid unpadded lengths (7 chars = 4 bytes)', () => {
    expect(new TextDecoder().decode(decodeBase32('MZXW6YQ'))).toBe('foob');
  });

  it('accepts lowercase, spaces and hyphens', () => {
    expect(encodeBase32(decodeBase32('jbsw y3dp-ehpk 3pxp'))).toBe('JBSWY3DPEHPK3PXP');
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['JBSW1', 'invalid_characters'],
    ['JBSW0Y3D', 'invalid_characters'],
    ['JBSW8Y3D', 'invalid_characters'],
    ['A', 'invalid_length'],
    ['MZXW6YQ==', 'invalid_padding'],
    ['MZ=XW6YQ', 'invalid_padding'],
    ['====', 'invalid_padding'],
  ])('rejects %j (%s)', (input, reason) => {
    try {
      decodeBase32(input);
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(Base32DecodeError);
      expect((error as Base32DecodeError).reason).toBe(reason);
    }
  });
});
