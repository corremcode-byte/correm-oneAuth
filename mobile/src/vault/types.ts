import type { OtpAccountInput, OtpAlgorithm, OtpDigits, OtpType } from '../otp/types';

/**
 * One stored authenticator account (doc 4.4 / A3). Lives ONLY inside the
 * encrypted vault document and in VaultService memory while unlocked.
 */
export interface VaultEntry extends OtpAccountInput {
  id: string;
  /** Key into the built-in icon set (see src/vault/icons.ts). */
  iconKey: string;
  sortOrder: number;
  /** Unix ms. */
  createdAt: number;
}

/**
 * What screens, stores and navigation may see: everything except the
 * secret. Codes are generated on demand by VaultService.
 */
export interface AccountSummary {
  id: string;
  type: OtpType;
  issuer: string;
  accountName: string;
  algorithm: OtpAlgorithm;
  digits: OtpDigits;
  period: number;
  counter: number;
  iconKey: string;
  sortOrder: number;
  createdAt: number;
}

/** Decrypted vault document (schema versioned for future migrations). */
export interface VaultDocument {
  version: 1;
  entries: VaultEntry[];
}

export function toSummary(entry: VaultEntry): AccountSummary {
  return {
    id: entry.id,
    type: entry.type,
    issuer: entry.issuer,
    accountName: entry.accountName,
    algorithm: entry.algorithm,
    digits: entry.digits,
    period: entry.period,
    counter: entry.counter,
    iconKey: entry.iconKey,
    sortOrder: entry.sortOrder,
    createdAt: entry.createdAt,
  };
}
