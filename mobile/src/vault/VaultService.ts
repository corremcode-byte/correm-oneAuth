import { z } from 'zod';
import { decodeBase32 } from '../otp/base32';
import { hotp, timeStep, totp } from '../otp/generator';
import { validateAccountLabels } from '../otp/otpauth';
import {
  ALGORITHMS,
  MAX_ACCOUNT_NAME_LENGTH,
  MAX_ISSUER_LENGTH,
  PERIOD_MAX,
  PERIOD_MIN,
  type OtpAccountInput,
} from '../otp/types';
import { BackupError, DATA_AAD } from '../backup/format';
import { AeadAuthError, KEY_BYTES, type Aead } from './aead';
import { base64ToBytes, bytesToBase64 } from './base64';
import type { VaultFileStore } from './fileStore';
import { DEFAULT_ICON_KEY, isIconKey, suggestIconKey } from './icons';
import { foldText } from './search';
import { toSummary, type AccountSummary, type VaultDocument, type VaultEntry } from './types';

/**
 * The authenticator vault (doc 4.4 / 6.2, A3).
 *
 * - A random 256-bit vault key lives in SecureStore
 *   (WHEN_UNLOCKED_THIS_DEVICE_ONLY); the AES-256-GCM ciphertext lives in a
 *   file in app storage. Every write uses a fresh random nonce.
 * - Secrets are decrypted ONLY here and ONLY while unlocked. Screens get
 *   `AccountSummary` (no secret) and codes; staged QR/manual input is held
 *   here behind an opaque token so secrets never reach stores, navigation
 *   params or logs.
 * - Every failure is a typed VaultError with a user-facing message; a
 *   tampered/corrupt vault is never overwritten or "repaired" silently.
 * - Mutations are serialised (single writer) and only applied in memory
 *   after the encrypted file was written successfully.
 */
export type VaultErrorKind =
  | 'locked'
  | 'key_missing'
  | 'tampered'
  | 'corrupt'
  | 'storage'
  | 'not_found'
  | 'invalid';

const MESSAGES: Record<VaultErrorKind, string> = {
  locked: 'Unlock OneAuth to see your codes.',
  key_missing:
    'Your saved accounts cannot be opened on this phone because their encryption key is missing. If backup was on, restore them from your backup.',
  tampered:
    'Your saved accounts could not be verified: the stored data was changed or damaged. They were not opened, to keep you safe.',
  corrupt: 'Your saved accounts are damaged and cannot be read.',
  storage: 'Your accounts could not be saved on this phone. Check free space and try again.',
  not_found: 'This account no longer exists.',
  invalid: 'This account could not be saved because some details are not valid.',
};

export class VaultError extends Error {
  constructor(readonly kind: VaultErrorKind) {
    super(MESSAGES[kind]);
    this.name = 'VaultError';
  }
}

export function isVaultError(error: unknown): error is VaultError {
  return error instanceof VaultError;
}

export interface VaultKeyStore {
  getVaultKey(): Promise<string | null>;
  setVaultKey(base64Key: string): Promise<void>;
  deleteVaultKey(): Promise<void>;
}

export interface VaultDeps {
  keys: VaultKeyStore;
  files: VaultFileStore;
  aead: Aead;
  randomBytes(length: number): Uint8Array;
  now?: () => number;
}

/** What the confirm screen may show about staged input (no secret). */
export interface CandidatePreview {
  type: OtpAccountInput['type'];
  issuer: string;
  accountName: string;
  algorithm: OtpAccountInput['algorithm'];
  digits: OtpAccountInput['digits'];
  period: number;
  counter: number;
  suggestedIconKey: string;
  /** An existing account with the same secret or the same issuer + name. */
  duplicateOf: AccountSummary | null;
}

export interface TotpCodes {
  code: string;
  nextCode: string;
}

const AAD = asciiBytes('oneauth-vault-v1');
const FORMAT = 'oneauth-vault';

const envelopeSchema = z.object({
  format: z.literal(FORMAT),
  v: z.literal(1),
  alg: z.literal('A256GCM'),
  data: z.string().min(1),
});

const entrySchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(['totp', 'hotp']),
  issuer: z.string().max(MAX_ISSUER_LENGTH * 2),
  accountName: z.string().min(1).max(MAX_ACCOUNT_NAME_LENGTH * 2),
  secret: z.string().regex(/^[A-Z2-7]{16,}$/),
  algorithm: z.enum(ALGORITHMS as [string, ...string[]]),
  digits: z.union([z.literal(6), z.literal(8)]),
  period: z.number().int().min(PERIOD_MIN).max(PERIOD_MAX),
  counter: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  iconKey: z.string().max(32),
  sortOrder: z.number().int(),
  createdAt: z.number(),
});

const documentSchema = z.object({
  version: z.literal(1),
  entries: z.array(entrySchema).max(10_000),
});

/** Phase 5: plaintext of an end-to-end encrypted backup (inside DATA_AAD AES-GCM). */
const BACKUP_DOC_FORMAT = 'oneauth-backup';
const BACKUP_DOC_VERSION = 1;
const backupHeaderSchema = z.object({
  format: z.literal(BACKUP_DOC_FORMAT),
  version: z.number().int().min(1),
});
const backupDocSchema = z.object({
  format: z.literal(BACKUP_DOC_FORMAT),
  version: z.literal(BACKUP_DOC_VERSION),
  createdAt: z.number(),
  entries: z.array(entrySchema).max(10_000),
});

export type RestoreMode = 'merge' | 'replace';

export interface BackupPreview {
  accountCount: number;
  createdAt: number;
}

export interface RestoreSummary {
  mode: RestoreMode;
  /** Accounts added to this phone. */
  added: number;
  /** Existing accounts whose HOTP counter moved forward. */
  updated: number;
  /** Backup accounts already on this phone (same secret or same issuer + name). */
  skipped: number;
  /** Accounts on this phone afterwards. */
  total: number;
}

interface Unlocked {
  key: Uint8Array;
  entries: VaultEntry[];
}

/** JSON with every non-ASCII char escaped, so bytes == char codes. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

function bytesToAscii(bytes: Uint8Array): string {
  let out = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sorted(entries: readonly VaultEntry[]): VaultEntry[] {
  return [...entries].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
}

function renumber(entries: readonly VaultEntry[]): VaultEntry[] {
  return entries.map((e, i) => (e.sortOrder === i ? e : { ...e, sortOrder: i }));
}

export class VaultService {
  private state: Unlocked | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly candidates = new Map<string, OtpAccountInput>();
  private readonly removed = new Map<string, VaultEntry>();
  private readonly hotpShown = new Map<string, string>();
  private readonly secretCache = new Map<string, Uint8Array>();
  private readonly codeCache = new Map<string, { step: number; codes: TotpCodes }>();
  private readonly now: () => number;
  private revision = 0;

  constructor(private readonly deps: VaultDeps) {
    this.now = deps.now ?? Date.now;
  }

  // ---------------------------------------------------------------- state

  isUnlocked(): boolean {
    return this.state !== null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Phase 5: increases on every successful write of the accounts (add, edit,
   * delete, reorder, HOTP counter, restore). Auto-backup compares it so a
   * plain lock/unlock does not upload anything.
   */
  contentRevision(): number {
    return this.revision;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private requireState(): Unlocked {
    if (!this.state) throw new VaultError('locked');
    return this.state;
  }

  /**
   * Loads the key and decrypts the vault. Creates a key on first use.
   * Throws VaultError: key_missing / tampered / corrupt / storage.
   */
  unlock(): Promise<void> {
    if (this.state) return Promise.resolve();
    return this.serial(async () => {
      if (this.state) return;
      let raw: string | null;
      let storedKey: string | null;
      try {
        [raw, storedKey] = await Promise.all([this.deps.files.read(), this.deps.keys.getVaultKey()]);
      } catch {
        throw new VaultError('storage');
      }
      if (storedKey === null) {
        // A ciphertext without its key can never be opened (Keychain wiped,
        // data copied from another phone…). Do NOT create a new key over it.
        if (raw !== null) throw new VaultError('key_missing');
        const key = this.deps.randomBytes(KEY_BYTES);
        try {
          await this.deps.keys.setVaultKey(bytesToBase64(key));
        } catch {
          throw new VaultError('storage');
        }
        this.state = { key, entries: [] };
        this.notify();
        return;
      }
      let key: Uint8Array;
      try {
        key = base64ToBytes(storedKey);
      } catch {
        throw new VaultError('corrupt');
      }
      if (key.length !== KEY_BYTES) throw new VaultError('corrupt');
      const entries = raw === null ? [] : await this.decrypt(key, raw);
      this.state = { key, entries: sorted(entries) };
      this.notify();
    });
  }

  /** Drops the key and every decrypted value from memory. */
  lock(): void {
    if (this.state) this.state.key.fill(0);
    this.state = null;
    this.candidates.clear();
    this.removed.clear();
    this.hotpShown.clear();
    for (const bytes of this.secretCache.values()) bytes.fill(0);
    this.secretCache.clear();
    this.codeCache.clear();
    this.notify();
  }

  /** Reinstall / explicit reset: removes ciphertext AND key. */
  async wipe(): Promise<void> {
    this.lock();
    await this.serial(async () => {
      await Promise.allSettled([this.deps.files.delete(), this.deps.keys.deleteVaultKey()]);
    });
  }

  private async decrypt(key: Uint8Array, raw: string): Promise<VaultEntry[]> {
    let sealed: Uint8Array;
    try {
      const envelope = envelopeSchema.parse(JSON.parse(raw));
      sealed = base64ToBytes(envelope.data);
    } catch {
      throw new VaultError('corrupt');
    }
    let plain: Uint8Array;
    try {
      plain = await this.deps.aead.open(key, sealed, AAD);
    } catch (error) {
      throw new VaultError(error instanceof AeadAuthError ? 'tampered' : 'storage');
    }
    try {
      const doc = documentSchema.parse(JSON.parse(bytesToAscii(plain)));
      plain.fill(0);
      for (const entry of doc.entries) decodeBase32(entry.secret);
      return doc.entries as VaultEntry[];
    } catch {
      throw new VaultError('corrupt');
    }
  }

  private async persist(key: Uint8Array, entries: readonly VaultEntry[]): Promise<void> {
    const doc: VaultDocument = { version: 1, entries: [...entries] };
    const plain = asciiBytes(asciiJson(doc));
    let sealed: Uint8Array;
    try {
      sealed = await this.deps.aead.seal(key, plain, AAD);
    } catch {
      throw new VaultError('storage');
    } finally {
      plain.fill(0);
    }
    const envelope = asciiJson({ format: FORMAT, v: 1, alg: 'A256GCM', data: bytesToBase64(sealed) });
    try {
      await this.deps.files.write(envelope);
    } catch {
      throw new VaultError('storage');
    }
  }

  /**
   * Single-writer mutation: compute the next entry list, write it, and only
   * then make it the in-memory state (a failed write changes nothing).
   */
  private mutate<T>(change: (entries: readonly VaultEntry[]) => { entries: VaultEntry[]; result: T }): Promise<T> {
    return this.serial(async () => {
      const st = this.requireState();
      const { entries, result } = change(st.entries);
      const next = renumber(sorted(entries));
      const key = st.key.slice();
      try {
        await this.persist(key, next);
      } finally {
        key.fill(0);
      }
      if (this.state === st) {
        st.entries = next;
        this.codeCache.clear();
        this.revision += 1;
        this.notify();
      }
      return result;
    });
  }

  // ---------------------------------------------------------------- reads

  listAccounts(): AccountSummary[] {
    return this.requireState().entries.map(toSummary);
  }

  getAccount(id: string): AccountSummary | null {
    const entry = this.state?.entries.find((e) => e.id === id);
    return entry ? toSummary(entry) : null;
  }

  private entry(id: string): VaultEntry {
    const entry = this.requireState().entries.find((e) => e.id === id);
    if (!entry) throw new VaultError('not_found');
    return entry;
  }

  private secretBytes(entry: VaultEntry): Uint8Array {
    let bytes = this.secretCache.get(entry.id);
    if (!bytes) {
      bytes = decodeBase32(entry.secret);
      this.secretCache.set(entry.id, bytes);
    }
    return bytes;
  }

  /** Current and next TOTP code (cached per time step). */
  totpCodes(id: string, nowMs: number = this.now()): TotpCodes {
    const entry = this.entry(id);
    if (entry.type !== 'totp') throw new VaultError('invalid');
    const step = timeStep(nowMs, entry.period);
    const cached = this.codeCache.get(id);
    if (cached && cached.step === step) return cached.codes;
    const secret = this.secretBytes(entry);
    const codes = {
      code: totp(secret, nowMs, entry.period, entry.algorithm, entry.digits),
      nextCode: totp(secret, nowMs + entry.period * 1000, entry.period, entry.algorithm, entry.digits),
    };
    this.codeCache.set(id, { step, codes });
    return codes;
  }

  /** Last HOTP code generated in this unlocked session (null if none). */
  hotpCode(id: string): string | null {
    this.entry(id);
    return this.hotpShown.get(id) ?? null;
  }

  /**
   * HOTP: generates the code for the stored counter and persists counter+1
   * BEFORE returning it, so a code is never shown twice for one counter and
   * a crash cannot make the counter go backwards. Serialised: two taps make
   * two separate increments only if the caller lets them through (the UI
   * blocks the second tap while the first is in flight).
   */
  nextHotp(id: string): Promise<string> {
    return this.serial(async () => {
      const st = this.requireState();
      const entry = st.entries.find((e) => e.id === id);
      if (!entry) throw new VaultError('not_found');
      if (entry.type !== 'hotp') throw new VaultError('invalid');
      if (entry.counter >= Number.MAX_SAFE_INTEGER) throw new VaultError('invalid');
      const code = hotp(this.secretBytes(entry), entry.counter, entry.algorithm, entry.digits);
      const next = st.entries.map((e) => (e.id === id ? { ...e, counter: e.counter + 1 } : e));
      const key = st.key.slice();
      try {
        await this.persist(key, next);
      } finally {
        key.fill(0);
      }
      if (this.state === st) {
        st.entries = next;
        this.hotpShown.set(id, code);
        this.revision += 1;
        this.notify();
      }
      return code;
    });
  }

  /** Same secret, or same issuer + account name (case/accent-insensitive). */
  findDuplicate(input: Pick<OtpAccountInput, 'issuer' | 'accountName' | 'secret'>): AccountSummary | null {
    const issuer = foldText(input.issuer);
    const name = foldText(input.accountName);
    const match = this.requireState().entries.find(
      (e) =>
        e.secret === input.secret ||
        (foldText(e.issuer) === issuer && foldText(e.accountName) === name),
    );
    return match ? toSummary(match) : null;
  }

  // ------------------------------------------------- staged (add flow)

  /** Holds validated input until the user confirms; returns an opaque token. */
  stage(input: OtpAccountInput): string {
    this.requireState();
    const token = hex(this.deps.randomBytes(16));
    this.candidates.set(token, { ...input });
    return token;
  }

  preview(token: string): CandidatePreview | null {
    const input = this.candidates.get(token);
    if (!input || !this.state) return null;
    return {
      type: input.type,
      issuer: input.issuer,
      accountName: input.accountName,
      algorithm: input.algorithm,
      digits: input.digits,
      period: input.period,
      counter: input.counter,
      suggestedIconKey: suggestIconKey(input.issuer),
      duplicateOf: this.findDuplicate(input),
    };
  }

  discard(token: string): void {
    this.candidates.delete(token);
  }

  /** Saves a staged account with the (possibly edited) labels and icon. */
  async commit(
    token: string,
    labels: { issuer: string; accountName: string; iconKey: string },
  ): Promise<AccountSummary> {
    const input = this.candidates.get(token);
    if (!input) throw new VaultError('not_found');
    const checked = validateAccountLabels(labels);
    if (!checked.ok) throw new VaultError('invalid');
    const id = hex(this.deps.randomBytes(16));
    const entry: VaultEntry = {
      ...input,
      issuer: checked.issuer,
      accountName: checked.accountName,
      id,
      iconKey: isIconKey(labels.iconKey) ? labels.iconKey : DEFAULT_ICON_KEY,
      sortOrder: Number.MAX_SAFE_INTEGER,
      createdAt: this.now(),
    };
    const saved = await this.mutate((entries) => ({ entries: [...entries, entry], result: id }));
    this.candidates.delete(token);
    return this.getAccount(saved) ?? toSummary(entry);
  }

  // ------------------------------------------------------- edits

  update(id: string, patch: { issuer: string; accountName: string; iconKey: string }): Promise<AccountSummary> {
    const checked = validateAccountLabels(patch);
    if (!checked.ok) return Promise.reject(new VaultError('invalid'));
    return this.mutate((entries) => {
      const found = entries.find((e) => e.id === id);
      if (!found) throw new VaultError('not_found');
      const updated: VaultEntry = {
        ...found,
        issuer: checked.issuer,
        accountName: checked.accountName,
        iconKey: isIconKey(patch.iconKey) ? patch.iconKey : found.iconKey,
      };
      return { entries: entries.map((e) => (e.id === id ? updated : e)), result: toSummary(updated) };
    });
  }

  /** Removes an account; it can be restored with `undoRemove` until locked. */
  remove(id: string): Promise<void> {
    return this.mutate((entries) => {
      const found = entries.find((e) => e.id === id);
      if (!found) throw new VaultError('not_found');
      return { entries: entries.filter((e) => e.id !== id), result: found };
    }).then((found) => {
      // Only after the write succeeded.
      this.removed.set(id, found);
      this.hotpShown.delete(id);
      this.secretCache.get(id)?.fill(0);
      this.secretCache.delete(id);
    });
  }

  undoRemove(id: string): Promise<AccountSummary> {
    return this.mutate((entries) => {
      const entry = this.removed.get(id);
      if (!entry) throw new VaultError('not_found');
      // Back to its old position: entries before it keep their order.
      const restored = { ...entry, sortOrder: entry.sortOrder - 0.5 };
      return { entries: [...entries, restored], result: toSummary(entry) };
    }).then((summary) => {
      this.removed.delete(id);
      return this.getAccount(id) ?? summary;
    });
  }

  /** The undo window closed: forget the removed account for good. */
  forgetRemoved(id: string): void {
    this.removed.delete(id);
  }

  /** `ids` must be exactly the current accounts in their new order. */
  reorder(ids: readonly string[]): Promise<void> {
    return this.mutate((entries) => {
      const current = new Set(entries.map((e) => e.id));
      if (ids.length !== current.size || new Set(ids).size !== ids.length || ids.some((id) => !current.has(id))) {
        throw new VaultError('invalid');
      }
      const byId = new Map(entries.map((e) => [e.id, e]));
      return {
        entries: ids.map((id, index) => ({ ...byId.get(id)!, sortOrder: index })),
        result: undefined,
      };
    });
  }

  // ----------------------------------------------- Phase 5: backup / restore

  /**
   * The current accounts as an encrypted backup document (AES-256-GCM with
   * the BACKUP key, aad "oneauth-backup-data-v1"). Secrets never leave this
   * class in clear: the caller only gets ciphertext.
   */
  exportBackup(backupKey: Uint8Array): Promise<{ ciphertext: Uint8Array; accountCount: number }> {
    return this.serial(async () => {
      const st = this.state;
      if (!st) throw new BackupError('locked');
      const doc = {
        format: BACKUP_DOC_FORMAT,
        version: BACKUP_DOC_VERSION,
        createdAt: this.now(),
        entries: st.entries,
      };
      const plain = asciiBytes(asciiJson(doc));
      try {
        const ciphertext = await this.deps.aead.seal(backupKey, plain, DATA_AAD);
        return { ciphertext, accountCount: st.entries.length };
      } finally {
        plain.fill(0);
      }
    });
  }

  private async openBackupDoc(backupKey: Uint8Array, ciphertext: Uint8Array) {
    let plain: Uint8Array;
    try {
      plain = await this.deps.aead.open(backupKey, ciphertext, DATA_AAD);
    } catch {
      // The wrapped key opened (right passphrase) but the data does not: damaged / tampered.
      throw new BackupError('corrupt');
    }
    let raw: unknown;
    try {
      raw = JSON.parse(bytesToAscii(plain));
    } catch {
      throw new BackupError('corrupt');
    } finally {
      plain.fill(0);
    }
    const header = backupHeaderSchema.safeParse(raw);
    if (!header.success) throw new BackupError('corrupt');
    if (header.data.version > BACKUP_DOC_VERSION) throw new BackupError('unsupported_format');
    const doc = backupDocSchema.safeParse(raw);
    if (!doc.success) throw new BackupError('corrupt');
    try {
      for (const entry of doc.data.entries) decodeBase32(entry.secret);
    } catch {
      throw new BackupError('corrupt');
    }
    return doc.data as { createdAt: number; entries: VaultEntry[] };
  }

  /** Decrypts and validates a backup without changing anything (count + date only). */
  async inspectBackup(backupKey: Uint8Array, ciphertext: Uint8Array): Promise<BackupPreview> {
    const doc = await this.openBackupDoc(backupKey, ciphertext);
    return { accountCount: doc.entries.length, createdAt: doc.createdAt };
  }

  /**
   * Restores a backup into this phone's vault.
   * - merge: keeps every local account, adds the ones the phone does not have
   *   (duplicate = same secret, or same issuer + account name); an HOTP
   *   counter only ever moves forward.
   * - replace: the vault becomes exactly the backup.
   * `discardUnreadable` (replace only) is the "my local vault is damaged"
   * path: when the vault cannot be opened (key missing / tampered /
   * corrupt), a NEW vault key is created and the unreadable data is
   * overwritten. Without it a locked vault is never touched.
   */
  restoreBackup(
    backupKey: Uint8Array,
    ciphertext: Uint8Array,
    mode: RestoreMode,
    options: { discardUnreadable?: boolean } = {},
  ): Promise<RestoreSummary> {
    return this.serial(async () => {
      const doc = await this.openBackupDoc(backupKey, ciphertext);
      const incoming = sorted(doc.entries);
      const st = this.state;

      if (!st) {
        if (mode !== 'replace' || !options.discardUnreadable) throw new BackupError('locked');
        const next = renumber(uniqueIds(incoming, new Set(), this.deps.randomBytes));
        const key = this.deps.randomBytes(KEY_BYTES);
        try {
          await this.deps.keys.setVaultKey(bytesToBase64(key));
        } catch {
          throw new VaultError('storage');
        }
        const copy = key.slice();
        try {
          await this.persist(copy, next);
        } finally {
          copy.fill(0);
        }
        this.state = { key, entries: next };
        this.revision += 1;
        this.notify();
        return { mode, added: next.length, updated: 0, skipped: 0, total: next.length };
      }

      let entries: VaultEntry[];
      let added = 0;
      let updated = 0;
      let skipped = 0;
      if (mode === 'replace') {
        entries = uniqueIds(incoming, new Set(), this.deps.randomBytes);
        added = entries.length;
      } else {
        entries = [...st.entries];
        const ids = new Set(entries.map((e) => e.id));
        let order = entries.length;
        for (const entry of incoming) {
          const issuer = foldText(entry.issuer);
          const name = foldText(entry.accountName);
          const index = entries.findIndex(
            (e) =>
              e.secret === entry.secret ||
              (foldText(e.issuer) === issuer && foldText(e.accountName) === name),
          );
          const existing = index >= 0 ? entries[index]! : null;
          if (existing) {
            if (
              existing.type === 'hotp' &&
              entry.type === 'hotp' &&
              existing.secret === entry.secret &&
              entry.counter > existing.counter
            ) {
              entries[index] = { ...existing, counter: entry.counter };
              updated += 1;
            } else {
              skipped += 1;
            }
            continue;
          }
          const id = ids.has(entry.id) ? hex(this.deps.randomBytes(16)) : entry.id;
          ids.add(id);
          entries.push({ ...entry, id, sortOrder: order });
          order += 1;
          added += 1;
        }
      }

      const next = renumber(sorted(entries));
      const key = st.key.slice();
      try {
        await this.persist(key, next);
      } finally {
        key.fill(0);
      }
      if (this.state === st) {
        st.entries = next;
        this.codeCache.clear();
        this.hotpShown.clear();
        for (const bytes of this.secretCache.values()) bytes.fill(0);
        this.secretCache.clear();
        this.removed.clear();
        this.revision += 1;
        this.notify();
      }
      return { mode, added, updated, skipped, total: next.length };
    });
  }
}

/** Backup entries keep their ids unless one is taken (or repeated in the backup). */
function uniqueIds(
  entries: readonly VaultEntry[],
  taken: Set<string>,
  randomBytes: (n: number) => Uint8Array,
): VaultEntry[] {
  return entries.map((entry) => {
    const id = taken.has(entry.id) ? hex(randomBytes(16)) : entry.id;
    taken.add(id);
    return id === entry.id ? entry : { ...entry, id };
  });
}
