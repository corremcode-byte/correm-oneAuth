import {
  Base32DecodeError,
  decodeBase32,
  encodeBase32,
  MAX_SECRET_BYTES,
  MIN_SECRET_BYTES,
} from './base32';
import {
  ALGORITHMS,
  DEFAULT_PERIOD,
  MAX_ACCOUNT_NAME_LENGTH,
  MAX_ISSUER_LENGTH,
  PERIOD_MAX,
  PERIOD_MIN,
  type OtpAccountInput,
  type OtpAlgorithm,
  type OtpDigits,
  type OtpType,
} from './types';

/**
 * Strict parser for Google's Key URI format (doc 3.9 / 4.4, [R3]):
 *   otpauth://TYPE/LABEL?secret=...&issuer=...&algorithm=...&digits=...&period=...&counter=...
 * Anything that is not a well-formed otpauth URI is rejected with a typed
 * error, so invalid data is never stored. Unknown parameters (image, color,
 * ...) are ignored; duplicated parameters are rejected (ambiguous).
 * Error messages never include the secret.
 */
export type OtpParseErrorCode =
  | 'not_otpauth'
  | 'too_long'
  | 'malformed'
  | 'unsupported_type'
  | 'duplicate_parameter'
  | 'missing_account'
  | 'invalid_label'
  | 'label_too_long'
  | 'missing_secret'
  | 'invalid_secret'
  | 'secret_too_short'
  | 'secret_too_long'
  | 'invalid_algorithm'
  | 'invalid_digits'
  | 'invalid_period'
  | 'missing_counter'
  | 'invalid_counter';

export interface OtpParseError {
  code: OtpParseErrorCode;
  message: string;
}

export type OtpParseResult =
  | { ok: true; account: OtpAccountInput }
  | { ok: false; error: OtpParseError };

const MESSAGES: Record<OtpParseErrorCode, string> = {
  not_otpauth: 'This QR code is not a 2-step verification code.',
  too_long: 'This QR code contains too much data to be a 2-step verification code.',
  malformed: 'This 2-step verification code is damaged. Ask the website for a new QR code.',
  unsupported_type: 'This kind of code is not supported. Only TOTP and HOTP codes can be added.',
  duplicate_parameter: 'This 2-step verification code is ambiguous (a setting appears twice).',
  missing_account: 'The account name is missing.',
  invalid_label: 'The issuer or account name contains characters that are not allowed.',
  label_too_long: `The issuer must be at most ${MAX_ISSUER_LENGTH} and the account name at most ${MAX_ACCOUNT_NAME_LENGTH} characters.`,
  missing_secret: 'The secret key is missing.',
  invalid_secret: 'The secret key is not valid. It may only contain letters A-Z and digits 2-7.',
  secret_too_short: 'The secret key is too short to be secure.',
  secret_too_long: 'The secret key is too long.',
  invalid_algorithm: 'The algorithm must be SHA1, SHA256 or SHA512.',
  invalid_digits: 'Codes must have 6 or 8 digits.',
  invalid_period: `The code period must be between ${PERIOD_MIN} and ${PERIOD_MAX} seconds.`,
  missing_counter: 'This counter-based (HOTP) code has no counter value.',
  invalid_counter: 'The counter value is not valid.',
};

export const MAX_URI_LENGTH = 2048;

function fail(code: OtpParseErrorCode): { ok: false; error: OtpParseError } {
  return { ok: false, error: { code, message: MESSAGES[code] } };
}

class ParseFailure extends Error {
  constructor(readonly code: OtpParseErrorCode) {
    super(code);
  }
}

function decodeComponent(value: string, plusIsSpace: boolean): string {
  try {
    return decodeURIComponent(plusIsSpace ? value.replace(/\+/g, ' ') : value);
  } catch {
    throw new ParseFailure('malformed');
  }
}

// Control characters (C0, DEL, C1) and bidi overrides that could spoof labels.
const FORBIDDEN_LABEL_CHARS = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;

/** Validates / normalises an issuer or account name (manual entry too). */
export function cleanLabel(value: string, max: number): string {
  const cleaned = value.trim();
  if (FORBIDDEN_LABEL_CHARS.test(cleaned)) throw new ParseFailure('invalid_label');
  if ([...cleaned].length > max) throw new ParseFailure('label_too_long');
  return cleaned;
}

/** Canonical base32 secret or a typed failure (shared with manual entry). */
export function canonicalSecret(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') throw new ParseFailure('missing_secret');
  let bytes: Uint8Array;
  try {
    bytes = decodeBase32(raw);
  } catch (error) {
    if (error instanceof Base32DecodeError && error.reason === 'empty') {
      throw new ParseFailure('missing_secret');
    }
    throw new ParseFailure('invalid_secret');
  }
  if (bytes.length < MIN_SECRET_BYTES) throw new ParseFailure('secret_too_short');
  if (bytes.length > MAX_SECRET_BYTES) throw new ParseFailure('secret_too_long');
  return encodeBase32(bytes);
}

function parseAlgorithm(raw: string | undefined): OtpAlgorithm {
  if (raw === undefined) return 'SHA1';
  const upper = raw.trim().toUpperCase().replace('-', '');
  const found = ALGORITHMS.find((a) => a === upper);
  if (!found) throw new ParseFailure('invalid_algorithm');
  return found;
}

function parseDigits(raw: string | undefined): OtpDigits {
  if (raw === undefined) return 6;
  if (raw === '6') return 6;
  if (raw === '8') return 8;
  throw new ParseFailure('invalid_digits');
}

function parsePeriod(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PERIOD;
  if (!/^\d{1,4}$/.test(raw)) throw new ParseFailure('invalid_period');
  const period = Number(raw);
  if (period < PERIOD_MIN || period > PERIOD_MAX) throw new ParseFailure('invalid_period');
  return period;
}

function parseCounter(raw: string | undefined): number {
  if (raw === undefined) throw new ParseFailure('missing_counter');
  if (!/^\d{1,16}$/.test(raw)) throw new ParseFailure('invalid_counter');
  const counter = Number(raw);
  if (!Number.isSafeInteger(counter)) throw new ParseFailure('invalid_counter');
  return counter;
}

function splitLabel(label: string): { issuer: string; accountName: string } {
  const colon = label.indexOf(':');
  if (colon === -1) return { issuer: '', accountName: label };
  return { issuer: label.slice(0, colon), accountName: label.slice(colon + 1) };
}

export function parseOtpauthUri(input: string): OtpParseResult {
  try {
    return { ok: true, account: parseOrThrow(input) };
  } catch (error) {
    if (error instanceof ParseFailure) return fail(error.code);
    return fail('malformed');
  }
}

function parseOrThrow(input: string): OtpAccountInput {
  const text = input.trim();
  if (text.length > MAX_URI_LENGTH) throw new ParseFailure('too_long');
  const match = /^otpauth:\/\/([^/?#]*)\/([^?#]*)(?:\?([^#]*))?(?:#.*)?$/i.exec(text);
  if (!match) {
    throw new ParseFailure(/^otpauth:/i.test(text) ? 'malformed' : 'not_otpauth');
  }
  const typeRaw = match[1]!.toLowerCase();
  if (typeRaw !== 'totp' && typeRaw !== 'hotp') throw new ParseFailure('unsupported_type');
  const type: OtpType = typeRaw;

  const params = new Map<string, string>();
  for (const pair of (match[3] ?? '').split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const key = decodeComponent(eq === -1 ? pair : pair.slice(0, eq), true).toLowerCase();
    const value = eq === -1 ? '' : decodeComponent(pair.slice(eq + 1), true);
    if (params.has(key)) throw new ParseFailure('duplicate_parameter');
    params.set(key, value);
  }

  const label = splitLabel(decodeComponent(match[2]!, false));
  const issuerParam = params.get('issuer');
  // The issuer parameter wins over the label prefix (Key URI format: they
  // should be equal; the parameter is the recommended source).
  const issuer = cleanLabel(
    issuerParam !== undefined && issuerParam.trim() !== '' ? issuerParam : label.issuer,
    MAX_ISSUER_LENGTH,
  );
  const accountName = cleanLabel(label.accountName, MAX_ACCOUNT_NAME_LENGTH);
  if (accountName === '') throw new ParseFailure('missing_account');

  return {
    type,
    issuer,
    accountName,
    secret: canonicalSecret(params.get('secret')),
    algorithm: parseAlgorithm(params.get('algorithm')),
    digits: parseDigits(params.get('digits')),
    period: type === 'totp' ? parsePeriod(params.get('period')) : DEFAULT_PERIOD,
    counter: type === 'hotp' ? parseCounter(params.get('counter')) : 0,
  };
}

/** Issuer + account name only (confirm / edit screens, vault updates). */
export function validateAccountLabels(fields: {
  issuer: string;
  accountName: string;
}):
  | { ok: true; issuer: string; accountName: string }
  | { ok: false; errors: Pick<ManualEntryErrors, 'issuer' | 'accountName'> } {
  const errors: Pick<ManualEntryErrors, 'issuer' | 'accountName'> = {};
  let issuer = '';
  let accountName = '';
  try {
    issuer = cleanLabel(fields.issuer, MAX_ISSUER_LENGTH);
  } catch (error) {
    errors.issuer = error instanceof ParseFailure ? MESSAGES[error.code] : MESSAGES.malformed;
  }
  try {
    accountName = cleanLabel(fields.accountName, MAX_ACCOUNT_NAME_LENGTH);
    if (accountName === '') throw new ParseFailure('missing_account');
  } catch (error) {
    errors.accountName = error instanceof ParseFailure ? MESSAGES[error.code] : MESSAGES.malformed;
  }
  if (errors.issuer || errors.accountName) return { ok: false, errors };
  return { ok: true, issuer, accountName };
}

/** Manual entry: the same rules as the QR parser, field by field. */
export interface ManualEntryFields {
  issuer: string;
  accountName: string;
  secret: string;
  type: OtpType;
  algorithm: OtpAlgorithm;
  digits: OtpDigits;
  period: string;
  counter: string;
}

export type ManualEntryErrors = Partial<Record<'issuer' | 'accountName' | 'secret' | 'period' | 'counter', string>>;

export function validateManualEntry(
  fields: ManualEntryFields,
): { ok: true; account: OtpAccountInput } | { ok: false; errors: ManualEntryErrors } {
  const errors: ManualEntryErrors = {};
  const attempt = <T>(field: keyof ManualEntryErrors, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (error) {
      errors[field] = error instanceof ParseFailure ? MESSAGES[error.code] : MESSAGES.malformed;
      return undefined;
    }
  };
  const issuer = attempt('issuer', () => cleanLabel(fields.issuer, MAX_ISSUER_LENGTH));
  const accountName = attempt('accountName', () => {
    const name = cleanLabel(fields.accountName, MAX_ACCOUNT_NAME_LENGTH);
    if (name === '') throw new ParseFailure('missing_account');
    return name;
  });
  const secret = attempt('secret', () => canonicalSecret(fields.secret));
  const period =
    fields.type === 'totp' ? attempt('period', () => parsePeriod(fields.period.trim() || undefined)) : DEFAULT_PERIOD;
  const counter =
    fields.type === 'hotp' ? attempt('counter', () => parseCounter(fields.counter.trim() || '0')) : 0;

  if (
    Object.keys(errors).length > 0 ||
    issuer === undefined ||
    accountName === undefined ||
    secret === undefined ||
    period === undefined ||
    counter === undefined
  ) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    account: {
      type: fields.type,
      issuer,
      accountName,
      secret,
      algorithm: fields.algorithm,
      digits: fields.digits,
      period,
      counter,
    },
  };
}
