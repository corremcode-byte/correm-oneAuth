import { hotp, totp } from './generator';
import type { OtpAlgorithm } from './types';

/**
 * On-device check of the code generator against the RFC test vectors
 * (RFC 4226 Appendix D, RFC 6238 Appendix B). Lets a tester confirm on a
 * real phone / Appetize that the JS engine (Hermes) computes the same
 * codes as the reference — no secrets involved.
 */
export interface SelfTestResult {
  passed: number;
  total: number;
  ok: boolean;
  durationMs: number;
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

const SEEDS: Record<OtpAlgorithm, Uint8Array> = {
  SHA1: ascii('12345678901234567890'),
  SHA256: ascii('12345678901234567890123456789012'),
  SHA512: ascii('1234567890123456789012345678901234567890123456789012345678901234'),
};

const HOTP_VECTORS = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];

const TOTP_VECTORS: [number, string, OtpAlgorithm][] = [
  [59, '94287082', 'SHA1'],
  [59, '46119246', 'SHA256'],
  [59, '90693936', 'SHA512'],
  [1111111109, '07081804', 'SHA1'],
  [1111111109, '68084774', 'SHA256'],
  [1111111109, '25091201', 'SHA512'],
  [1234567890, '89005924', 'SHA1'],
  [1234567890, '91819424', 'SHA256'],
  [1234567890, '93441116', 'SHA512'],
  [20000000000, '65353130', 'SHA1'],
  [20000000000, '77737706', 'SHA256'],
  [20000000000, '47863826', 'SHA512'],
];

export function runGeneratorSelfTest(now: () => number = Date.now): SelfTestResult {
  const start = now();
  let passed = 0;
  HOTP_VECTORS.forEach((expected, counter) => {
    if (hotp(SEEDS.SHA1, counter, 'SHA1', 6) === expected) passed += 1;
  });
  for (const [seconds, expected, algorithm] of TOTP_VECTORS) {
    if (totp(SEEDS[algorithm], seconds * 1000, 30, algorithm, 8) === expected) passed += 1;
  }
  const total = HOTP_VECTORS.length + TOTP_VECTORS.length;
  return { passed, total, ok: passed === total, durationMs: now() - start };
}
