import * as Crypto from 'expo-crypto';
import { SecureStorage } from '../../src/security/secureStorage';
import { expoAead } from '../../src/vault/aead';
import { createFileStore, type VaultFileStore } from '../../src/vault/fileStore';
import { VaultService } from '../../src/vault/VaultService';
import type { OtpAccountInput } from '../../src/otp/types';

/** Clears the in-memory SecureStore and Documents mocks (test/setup.ts). */
export function resetDeviceStorage(): void {
  (jest.requireMock('expo-secure-store') as { __store: Map<string, string> }).__store.clear();
  (jest.requireMock('expo-file-system') as { __files: Map<string, string> }).__files.clear();
}

export function vaultFiles(): Map<string, string> {
  return (jest.requireMock('expo-file-system') as { __files: Map<string, string> }).__files;
}

export function makeVault(
  overrides: Partial<{ files: VaultFileStore; storage: SecureStorage; now: () => number }> = {},
) {
  const storage = overrides.storage ?? new SecureStorage();
  const files = overrides.files ?? createFileStore();
  const vault = new VaultService({
    keys: storage,
    files,
    aead: expoAead,
    randomBytes: (n) => Crypto.getRandomBytes(n),
    now: overrides.now,
  });
  return { vault, storage, files };
}

export const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"

export function account(overrides: Partial<OtpAccountInput> = {}): OtpAccountInput {
  return {
    type: 'totp',
    issuer: 'GitHub',
    accountName: 'alice@example.com',
    secret: RFC_SECRET,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
    ...overrides,
  };
}

/** Stage + commit in one go (what the confirm screen does). */
export async function addAccount(vault: VaultService, input: OtpAccountInput, iconKey = 'generic') {
  const token = vault.stage(input);
  return vault.commit(token, { issuer: input.issuer, accountName: input.accountName, iconKey });
}

/** A distinct valid base32 secret per index (20 bytes). */
export function secretFor(i: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let out = '';
  let n = i + 1;
  for (let k = 0; k < 32; k += 1) {
    out += alphabet[(n * 7 + k * 13) % 32];
    n = Math.floor(n / 2) + k;
  }
  return out;
}
