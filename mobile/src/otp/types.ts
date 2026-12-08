/** Shared OTP types (RFC 4226 HOTP / RFC 6238 TOTP, Google Key URI format). */
export type OtpType = 'totp' | 'hotp';
export type OtpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';
export type OtpDigits = 6 | 8;

export const ALGORITHMS: readonly OtpAlgorithm[] = ['SHA1', 'SHA256', 'SHA512'];
export const DIGITS: readonly OtpDigits[] = [6, 8];
export const PERIOD_MIN = 15;
export const PERIOD_MAX = 120;
export const DEFAULT_PERIOD = 30;

/** Limits for user-visible labels (Key URI labels are short in practice). */
export const MAX_ISSUER_LENGTH = 64;
export const MAX_ACCOUNT_NAME_LENGTH = 128;

/**
 * A validated account, ready to be stored. `secret` is canonical base32
 * (uppercase, unpadded). Only the vault and the add-account parser ever
 * hold this object; screens get `AccountSummary` (no secret).
 */
export interface OtpAccountInput {
  type: OtpType;
  issuer: string;
  accountName: string;
  secret: string;
  algorithm: OtpAlgorithm;
  digits: OtpDigits;
  period: number;
  counter: number;
}
