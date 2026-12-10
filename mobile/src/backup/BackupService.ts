import { z } from 'zod';
import type { AuthApi } from '../api/endpoints';
import { ErrorCode, isApiError } from '../api/errors';
import type { BackupList } from '../api/schemas';
import { passphraseStrength } from '../features/backup/passphrase';
import { isDeviceKeyError } from '../security/deviceKeyErrors';
import { logger } from '../security/logger';
import { useBackupStore } from '../stores/backupStore';
import type { Aead } from '../vault/aead';
import { base64ToBytes, bytesToBase64 } from '../vault/base64';
import type {
  RestoreMode,
  RestoreSummary,
  VaultService,
} from '../vault/VaultService';
import {
  BACKUP_CIPHER,
  BACKUP_FORMAT_VERSION,
  BackupError,
  checkEnvelope,
  deriveWrappingKey,
  kdfParamsSchema,
  newKdfParams,
  unwrapBackupKey,
  wrapBackupKey,
  type DeriveKey,
  type KdfParams,
  type KdfProgress,
} from './format';

/**
 * Encrypted backup + restore on the phone (doc 4.7 / 9.8, B5).
 *
 * - Turning backup on: passphrase -> Argon2id -> wraps a random backup key
 *   (BK). The BK and the wrapped BK are kept in SecureStore, the passphrase
 *   is forgotten immediately. Later uploads need no passphrase.
 * - Auto-backup: every change of the accounts (vault revision) marks the
 *   backup "pending"; after a short debounce ONE signed upload (one
 *   biometric prompt) sends the newest state. Offline / server errors retry
 *   with backoff; a cancelled biometric prompt or a conflict waits for the
 *   user ("Back up now").
 * - Restore: download (signed) -> passphrase -> unwrap BK -> decrypt ->
 *   merge or replace. The derived key runs ONCE; the preview and the final
 *   restore share it in memory only.
 */
export interface BackupStorage {
  getBackupKey(): Promise<string | null>;
  setBackupKey(base64Key: string): Promise<void>;
  getBackupState(): Promise<string | null>;
  setBackupState(json: string): Promise<void>;
  clearBackup(): Promise<void>;
}

export type BackupApi = Pick<
  AuthApi,
  | 'listBackups'
  | 'uploadBackup'
  | 'downloadBackup'
  | 'markBackupRestored'
  | 'deleteBackups'
>;

export type BackupVault = Pick<
  VaultService,
  | 'exportBackup'
  | 'inspectBackup'
  | 'restoreBackup'
  | 'subscribe'
  | 'contentRevision'
  | 'isUnlocked'
>;

export interface BackupDeps {
  api: BackupApi;
  vault: BackupVault;
  storage: BackupStorage;
  aead: Aead;
  randomBytes(length: number): Uint8Array;
  derive?: DeriveKey;
  /** Wait after the last change before uploading (default 5 s). */
  debounceMs?: number;
  /** Retry delays after network / server failures (default 30 s, 2 min, 10 min). */
  retryDelaysMs?: readonly number[];
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const stateSchema = z.object({
  v: z.literal(1),
  wrappedVaultKey: z.string().min(1),
  kdf: kdfParamsSchema,
  /** Latest server version this phone knows (next upload's baseVersion). */
  baseVersion: z.number().int().positive().nullable(),
  lastBackupAt: z.string().nullable(),
  /** Local accounts changed since the last successful upload. */
  pending: z.boolean(),
});
type StoredState = z.output<typeof stateSchema>;

export interface PasswordContext {
  email?: string | null;
  name?: string | null;
}

export interface RestorePreview {
  version: number;
  accountCount: number;
  createdAt: number;
}

interface PendingRestore {
  backupKey: Uint8Array;
  ciphertext: Uint8Array;
  version: number;
  wrappedVaultKey: string;
  kdf: KdfParams;
  accountCount: number;
  createdAt: number;
}

const RETRYABLE_KINDS = new Set(['offline', 'network', 'timeout']);

function isRetryable(error: unknown): boolean {
  if (!isApiError(error)) return false;
  if (RETRYABLE_KINDS.has(error.kind)) return true;
  return error.status !== null && (error.status >= 500 || error.status === 429);
}

export class BackupService {
  private cached: StoredState | null = null;
  private loaded = false;
  private unsubscribe: (() => void) | null = null;
  private timer: unknown = null;
  private attempts = 0;
  /** Auto-upload paused until the next change / manual "Back up now". */
  private blocked = false;
  private lastRevision = -1;
  private running: Promise<void> | null = null;
  private pendingRestore: PendingRestore | null = null;
  private readonly derive: DeriveKey;
  private readonly debounceMs: number;
  private readonly retryDelays: readonly number[];
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: BackupDeps) {
    this.derive = deps.derive ?? deriveWrappingKey;
    this.debounceMs = deps.debounceMs ?? 5_000;
    this.retryDelays = deps.retryDelaysMs ?? [30_000, 120_000, 600_000];
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      deps.clearTimer ??
      ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  // -------------------------------------------------------------- state ----

  /** Reads the stored settings (call once per sign-in; cheap afterwards). */
  async load(): Promise<boolean> {
    let state: StoredState | null = null;
    try {
      const raw = await this.deps.storage.getBackupState();
      if (raw !== null) {
        const parsed = stateSchema.safeParse(JSON.parse(raw));
        state = parsed.success ? parsed.data : null;
        if (!parsed.success)
          logger.warn('Backup settings unreadable; backup shown as off');
      }
    } catch {
      state = null;
    }
    this.cached = state;
    this.loaded = true;
    this.publish();
    return state !== null;
  }

  isEnabled(): boolean {
    return this.cached !== null;
  }

  private async save(state: StoredState): Promise<void> {
    await this.deps.storage.setBackupState(JSON.stringify(state));
    this.cached = state;
  }

  private publish(
    patch: Partial<
      Parameters<ReturnType<typeof useBackupStore.getState>['set']>[0]
    > = {},
  ): void {
    const s = this.cached;
    useBackupStore.getState().set({
      enabled: s !== null,
      lastBackupAt: s?.lastBackupAt ?? null,
      version: s?.baseVersion ?? null,
      pending: s?.pending ?? false,
      ...(s === null ? { phase: 'idle', message: null } : {}),
      ...patch,
    });
  }

  private async backupKey(): Promise<Uint8Array> {
    const raw = await this.deps.storage.getBackupKey();
    if (raw === null || this.cached === null)
      throw new BackupError('not_enabled');
    try {
      const key = base64ToBytes(raw);
      if (key.length === 32) return key;
    } catch {
      // fall through
    }
    throw new BackupError('not_enabled');
  }

  private checkPassphrase(passphrase: string, context: PasswordContext): void {
    if (!passphraseStrength(passphrase, context).acceptable) {
      throw new BackupError('weak_passphrase');
    }
  }

  // ------------------------------------------------------------- enable ----

  /**
   * Turns backup on: new backup key, Argon2id-wrapped with the passphrase,
   * then the first upload. Offline: backup is on and the upload waits.
   * Returns the server list seen before enabling (UI: "replaces a backup
   * made on another phone").
   */
  async enable(
    passphrase: string,
    options: { context?: PasswordContext; onProgress?: KdfProgress } = {},
  ): Promise<{ uploaded: boolean }> {
    this.checkPassphrase(passphrase, options.context ?? {});
    if (!this.deps.vault.isUnlocked()) throw new BackupError('locked');
    const list = await this.deps.api.listBackups();
    const backupKey = this.deps.randomBytes(32);
    const kdf = newKdfParams(this.deps.randomBytes);
    const wrapped = await this.wrap(
      passphrase,
      kdf,
      backupKey,
      options.onProgress,
    );
    await this.deps.storage.setBackupKey(bytesToBase64(backupKey));
    backupKey.fill(0);
    await this.save({
      v: 1,
      wrappedVaultKey: bytesToBase64(wrapped),
      kdf,
      baseVersion: list.latestVersion,
      lastBackupAt: null,
      pending: true,
    });
    this.blocked = false;
    this.lastRevision = this.deps.vault.contentRevision();
    this.publish();
    return this.firstUpload();
  }

  /** New passphrase: re-wraps the SAME backup key and uploads a new version. */
  async changePassphrase(
    passphrase: string,
    options: { context?: PasswordContext; onProgress?: KdfProgress } = {},
  ): Promise<{ uploaded: boolean }> {
    if (!this.loaded) await this.load();
    const state = this.cached;
    if (!state) throw new BackupError('not_enabled');
    this.checkPassphrase(passphrase, options.context ?? {});
    const backupKey = await this.backupKey();
    const kdf = newKdfParams(this.deps.randomBytes);
    try {
      const wrapped = await this.wrap(
        passphrase,
        kdf,
        backupKey,
        options.onProgress,
      );
      await this.save({
        ...state,
        wrappedVaultKey: bytesToBase64(wrapped),
        kdf,
        pending: true,
      });
    } finally {
      backupKey.fill(0);
    }
    this.blocked = false;
    this.publish();
    return this.firstUpload();
  }

  private async wrap(
    passphrase: string,
    kdf: KdfParams,
    backupKey: Uint8Array,
    onProgress?: KdfProgress,
  ): Promise<Uint8Array> {
    const wrappingKey = await this.derive(passphrase, kdf, onProgress);
    try {
      return await wrapBackupKey(this.deps.aead, wrappingKey, backupKey);
    } finally {
      wrappingKey.fill(0);
    }
  }

  private async firstUpload(): Promise<{ uploaded: boolean }> {
    try {
      await this.backupNow();
      return { uploaded: true };
    } catch (error) {
      if (isRetryable(error)) {
        this.scheduleRetry();
        return { uploaded: false };
      }
      if (isDeviceKeyError(error)) {
        // Prompt cancelled: backup is on, the upload waits for "Back up now".
        this.blocked = true;
        this.publish({ phase: 'waiting' });
        return { uploaded: false };
      }
      throw error;
    }
  }

  /** Turn backup off: deletes every server version, then the local key. */
  async disable(): Promise<number> {
    const { deleted } = await this.deps.api.deleteBackups();
    await this.forgetLocally();
    return deleted;
  }

  /** Local only (sign-out / revoked device / server already empty). */
  async forgetLocally(): Promise<void> {
    this.cancelTimer();
    this.cancelRestore();
    await this.deps.storage.clearBackup();
    this.cached = null;
    this.blocked = false;
    this.attempts = 0;
    this.publish();
  }

  listVersions(): Promise<BackupList> {
    return this.deps.api.listBackups();
  }

  // ------------------------------------------------------------- upload ----

  /**
   * Uploads the current accounts now (single flight). `overwrite` answers a
   * conflict with "keep this phone's accounts as the newest version" (older
   * versions stay on the server).
   */
  backupNow(options: { overwrite?: boolean } = {}): Promise<void> {
    this.running ??= this.upload(options.overwrite ?? false).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async upload(overwrite: boolean): Promise<void> {
    if (!this.loaded) await this.load();
    let state = this.cached;
    if (!state) throw new BackupError('not_enabled');
    if (!this.deps.vault.isUnlocked()) throw new BackupError('locked');
    this.cancelTimer();
    const revision = this.deps.vault.contentRevision();
    const backupKey = await this.backupKey();
    this.publish({ phase: 'uploading', message: null });
    let exported: { ciphertext: Uint8Array };
    try {
      exported = await this.deps.vault.exportBackup(backupKey);
    } finally {
      backupKey.fill(0);
    }
    const body = (baseVersion: number | null) => ({
      baseVersion,
      formatVersion: BACKUP_FORMAT_VERSION,
      cipher: BACKUP_CIPHER,
      kdf: state!.kdf as Record<string, unknown>,
      wrappedVaultKey: state!.wrappedVaultKey,
      ciphertext: bytesToBase64(exported.ciphertext),
    });
    try {
      let result;
      try {
        result = await this.deps.api.uploadBackup(body(state.baseVersion));
      } catch (error) {
        const latest = conflictVersion(error);
        if (latest === undefined || !overwrite) throw error;
        result = await this.deps.api.uploadBackup(body(latest));
      }
      state = {
        ...this.cached!,
        baseVersion: result.version,
        lastBackupAt: result.createdAt,
        // A change made while uploading still needs its own upload.
        pending: this.deps.vault.contentRevision() !== revision,
      };
      await this.save(state);
      this.attempts = 0;
      this.blocked = false;
      this.publish({
        phase: state.pending ? 'waiting' : 'idle',
        message: null,
      });
      if (state.pending) this.schedule(this.debounceMs);
    } catch (error) {
      await this.markPending();
      if (conflictVersion(error) !== undefined) {
        this.blocked = true;
        this.publish({
          phase: 'conflict',
          message: new BackupError('conflict').message,
        });
        throw new BackupError('conflict');
      }
      if (
        isApiError(error) &&
        (error.code === ErrorCode.BACKUP_TOO_LARGE ||
          error.code === ErrorCode.PAYLOAD_TOO_LARGE)
      ) {
        this.blocked = true;
        this.publish({
          phase: 'error',
          message: new BackupError('too_large').message,
        });
        throw new BackupError('too_large');
      }
      this.publish({ phase: isRetryable(error) ? 'waiting' : 'error' });
      throw error;
    }
  }

  private async markPending(): Promise<void> {
    if (this.cached && !this.cached.pending) {
      await this.save({ ...this.cached, pending: true }).catch(() => undefined);
    }
  }

  // --------------------------------------------------------- auto-backup ----

  /** Starts watching the vault (signed in + backup on). Idempotent. */
  async start(): Promise<void> {
    if (this.unsubscribe) return;
    await this.load();
    this.lastRevision = this.deps.vault.contentRevision();
    this.unsubscribe = this.deps.vault.subscribe(() => this.onVaultEvent());
    this.onVaultEvent();
  }

  /** Sign-out / session ended: stop watching and forget the in-memory state. */
  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cancelTimer();
    this.cancelRestore();
    this.cached = null;
    this.loaded = false;
    this.blocked = false;
    this.attempts = 0;
    useBackupStore.getState().reset();
  }

  private onVaultEvent(): void {
    const revision = this.deps.vault.contentRevision();
    const changed = revision !== this.lastRevision;
    this.lastRevision = revision;
    if (!this.cached) return;
    if (changed) {
      this.blocked = false;
      this.attempts = 0;
      void this.markPending().then(() => this.publish({ phase: 'waiting' }));
    }
    if (
      (changed || this.cached.pending) &&
      !this.blocked &&
      this.timer === null &&
      this.deps.vault.isUnlocked()
    ) {
      this.schedule(this.debounceMs);
    }
  }

  /** App came back online / to the foreground: try a waiting upload. */
  retryPending(): void {
    if (this.cached?.pending && !this.blocked && this.deps.vault.isUnlocked())
      this.schedule(0);
  }

  private schedule(ms: number): void {
    this.cancelTimer();
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.runAuto();
    }, ms);
  }

  private scheduleRetry(): void {
    const delay =
      this.retryDelays[Math.min(this.attempts, this.retryDelays.length - 1)] ??
      600_000;
    this.attempts += 1;
    this.schedule(delay);
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  private async runAuto(): Promise<void> {
    if (!this.cached?.pending || this.blocked || !this.deps.vault.isUnlocked())
      return;
    try {
      await this.backupNow();
    } catch (error) {
      if (isRetryable(error)) {
        this.scheduleRetry();
      } else if (isDeviceKeyError(error)) {
        this.blocked = true;
        this.publish({
          phase: 'waiting',
          message: 'Backup is waiting: tap "Back up now" to confirm.',
        });
      } else if (!(error instanceof BackupError)) {
        this.blocked = true;
        logger.warn('Automatic backup failed', {
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
  }

  // ------------------------------------------------------------ restore ----

  /**
   * Step 1: download (signed) + passphrase. Wrong passphrase / damaged /
   * unsupported backups fail HERE without touching the vault.
   */
  async prepareRestore(
    passphrase: string,
    version: number | null,
    onProgress?: KdfProgress,
  ): Promise<RestorePreview> {
    this.cancelRestore();
    let download;
    try {
      download = await this.deps.api.downloadBackup(version);
    } catch (error) {
      if (isApiError(error) && error.status === 404)
        throw new BackupError('no_backup');
      throw error;
    }
    const envelope = checkEnvelope(download);
    const wrappingKey = await this.derive(passphrase, envelope.kdf, onProgress);
    let backupKey: Uint8Array;
    try {
      backupKey = await unwrapBackupKey(
        this.deps.aead,
        wrappingKey,
        envelope.wrappedKey,
      );
    } finally {
      wrappingKey.fill(0);
    }
    try {
      const preview = await this.deps.vault.inspectBackup(
        backupKey,
        envelope.ciphertext,
      );
      this.pendingRestore = {
        backupKey,
        ciphertext: envelope.ciphertext,
        version: envelope.version,
        wrappedVaultKey: download.wrappedVaultKey,
        kdf: envelope.kdf,
        ...preview,
      };
      return { version: envelope.version, ...preview };
    } catch (error) {
      backupKey.fill(0);
      throw error;
    }
  }

  hasPendingRestore(): boolean {
    return this.pendingRestore !== null;
  }

  /**
   * Step 2: write the accounts (merge / replace), audit "restored", and keep
   * backing up from this phone with the same backup key.
   */
  async completeRestore(
    mode: RestoreMode,
    options: { discardUnreadable?: boolean } = {},
  ): Promise<RestoreSummary> {
    const pending = this.pendingRestore;
    if (!pending) throw new BackupError('no_restore_pending');
    const summary = await this.deps.vault.restoreBackup(
      pending.backupKey,
      pending.ciphertext,
      mode,
      options,
    );
    await this.deps.api
      .markBackupRestored(pending.version)
      .catch(() => undefined);
    let latest = pending.version;
    try {
      latest =
        (await this.deps.api.listBackups()).latestVersion ?? pending.version;
    } catch {
      // Keep the downloaded version; a later upload resolves a mismatch (409).
    }
    const differs =
      latest !== pending.version ||
      (mode === 'merge' && summary.total !== pending.accountCount);
    await this.deps.storage.setBackupKey(bytesToBase64(pending.backupKey));
    await this.save({
      v: 1,
      wrappedVaultKey: pending.wrappedVaultKey,
      kdf: pending.kdf,
      baseVersion: latest,
      lastBackupAt: new Date(pending.createdAt).toISOString(),
      pending: differs,
    });
    this.cancelRestore();
    this.blocked = false;
    this.lastRevision = this.deps.vault.contentRevision();
    this.publish({ phase: differs ? 'waiting' : 'idle', message: null });
    if (differs && this.unsubscribe) this.schedule(this.debounceMs);
    return summary;
  }

  cancelRestore(): void {
    this.pendingRestore?.backupKey.fill(0);
    this.pendingRestore = null;
  }
}

function conflictVersion(error: unknown): number | null | undefined {
  if (!isApiError(error) || error.code !== ErrorCode.BACKUP_VERSION_CONFLICT)
    return undefined;
  const details = error.details as { latestVersion?: unknown } | undefined;
  const latest = details?.latestVersion;
  return typeof latest === 'number' ? latest : null;
}
