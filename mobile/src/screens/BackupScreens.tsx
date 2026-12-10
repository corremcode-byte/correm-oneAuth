import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { BackupList } from '../api/schemas';
import type { RestorePreview } from '../backup/BackupService';
import { benchmarkKdf, isBackupError } from '../backup/format';
import {
  passphraseStrength,
  validateNewPassphrase,
} from '../features/backup/passphrase';
import { userMessage } from '../features/errors/messages';
import { useSensitiveScreen } from '../security/screenProtection';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import { useBackupStore } from '../stores/backupStore';
import { useVaultStore } from '../stores/vaultStore';
import {
  AppText,
  Button,
  Checkbox,
  EmptyState,
  ErrorBanner,
  InfoBox,
  LoadingView,
  Screen,
  TextField,
} from '../ui/components';
import { useTheme } from '../ui/theme';
import type { RestoreMode, RestoreSummary } from '../vault/VaultService';

/**
 * Phase 5 backup screens (doc 4.7 / 9.8, A10 "backup"): status + versions,
 * turn on (passphrase + strength meter + big warning), change passphrase,
 * turn off (deletes every server version), restore (merge / replace).
 */

function formatDate(value: string | number | null): string {
  if (value === null) return 'never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'unknown' : date.toLocaleString();
}

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function PassphraseMeter({ passphrase }: { passphrase: string }) {
  const t = useTheme();
  const user = useAuthStore((s) => s.user);
  if (passphrase.length === 0) return null;
  const strength = passphraseStrength(passphrase, {
    email: user?.email,
    name: user?.name,
  });
  const color =
    strength.score >= 4
      ? t.colors.success
      : strength.score >= 3
        ? t.colors.primary
        : t.colors.danger;
  return (
    <View testID="passphrase-meter" style={{ gap: t.spacing.xs }}>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={`Passphrase strength: ${strength.label}`}
        accessibilityValue={{ min: 0, max: 4, now: strength.score }}
        style={{
          height: 8,
          borderRadius: 4,
          backgroundColor: t.colors.surfaceAlt,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            width: `${(strength.score / 4) * 100}%`,
            height: 8,
            backgroundColor: color,
          }}
        />
      </View>
      <AppText variant="small" testID="passphrase-strength">
        Strength: {strength.label}
      </AppText>
      {strength.tips.slice(0, 2).map((tip) => (
        <AppText key={tip} variant="small">
          {tip}
        </AppText>
      ))}
    </View>
  );
}

function KdfProgress({ fraction }: { fraction: number | null }) {
  if (fraction === null) return null;
  return (
    <AppText
      variant="small"
      testID="kdf-progress"
      accessibilityLiveRegion="polite"
    >
      Protecting your backup with your passphrase… {Math.round(fraction * 100)}%
    </AppText>
  );
}

// -------------------------------------------------------------- status ----

type VersionsState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; list: BackupList };

export function BackupScreen() {
  const router = useRouter();
  const t = useTheme();
  const backup = services().backup;
  const status = useBackupStore();
  const [versions, setVersions] = useState<VersionsState>({ kind: 'loading' });
  const [banner, setBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [speed, setSpeed] = useState<string | null>(null);

  const fetchVersions = useCallback(
    (isActive: () => boolean = () => true) => {
      if (!backup) return Promise.resolve();
      return backup.listVersions().then(
        (list) => {
          if (isActive()) setVersions({ kind: 'loaded', list });
        },
        (error: unknown) => {
          if (isActive())
            setVersions({ kind: 'error', message: userMessage(error) });
        },
      );
    },
    [backup],
  );

  useEffect(() => {
    void backup?.load();
  }, [backup]);

  // Reload the list whenever the backup state changes (also when this screen
  // comes back into view after turning on / restoring / changing passphrase).
  const enabled = status.enabled;
  const latestVersion = status.version;
  useEffect(() => {
    let active = true;
    void fetchVersions(() => active);
    return () => {
      active = false;
    };
  }, [fetchVersions, enabled, latestVersion]);

  const reloadVersions = async () => {
    setVersions({ kind: 'loading' });
    await fetchVersions();
  };

  if (!backup) {
    return (
      <Screen testID="backup-screen">
        <EmptyState
          testID="backup-unavailable"
          title="Backup is not available"
          message="Sign in to your OneAuth account to back up your accounts."
        />
      </Screen>
    );
  }

  const run = async (action: () => Promise<unknown>, done?: string) => {
    setBanner(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
      await fetchVersions();
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  const count =
    versions.kind === 'loaded' ? versions.list.backups.length : null;

  return (
    <Screen testID="backup-screen">
      <AppText variant="heading">Encrypted backup</AppText>
      <ErrorBanner message={banner} testID="backup-error" />
      {notice ? (
        <AppText testID="backup-notice" accessibilityLiveRegion="polite">
          {notice}
        </AppText>
      ) : null}

      {status.enabled === null ? <LoadingView label="Loading backup" /> : null}

      {status.enabled === false ? (
        <View style={{ gap: t.spacing.sm }} testID="backup-off">
          <InfoBox>
            <AppText>
              Backup is off. Turn it on to keep an end-to-end encrypted copy of
              your accounts. Only your backup passphrase can open it: not
              Correm, not your administrator, not us.
            </AppText>
          </InfoBox>
          <Button
            label="Turn on backup"
            onPress={() => router.push('/backup/enable')}
            testID="backup-enable"
          />
          <Button
            label="Restore from a backup"
            variant="secondary"
            onPress={() => router.push('/backup/restore')}
            testID="backup-restore"
          />
        </View>
      ) : null}

      {status.enabled ? (
        <View style={{ gap: t.spacing.sm }} testID="backup-on">
          <View
            style={{
              padding: t.spacing.md,
              borderRadius: t.radius.md,
              backgroundColor: t.colors.surface,
              gap: t.spacing.xs,
            }}
          >
            <AppText variant="title">Backup is on</AppText>
            <AppText variant="small" testID="backup-last">
              Last backup: {formatDate(status.lastBackupAt)}
              {status.version ? ` (version ${status.version})` : ''}
            </AppText>
            {status.phase === 'uploading' ? (
              <AppText variant="small" testID="backup-phase">
                Backing up now…
              </AppText>
            ) : status.pending ? (
              <AppText variant="small" testID="backup-phase">
                {status.message ??
                  'Recent changes are waiting to be backed up.'}
              </AppText>
            ) : null}
          </View>

          {status.phase === 'conflict' ? (
            <View style={{ gap: t.spacing.sm }} testID="backup-conflict">
              <ErrorBanner
                message={status.message}
                testID="backup-conflict-message"
              />
              <Button
                label="Restore and merge the newer backup"
                onPress={() => router.push('/backup/restore')}
                testID="backup-conflict-restore"
              />
              <Button
                label="Keep this phone’s accounts as the newest backup"
                variant="secondary"
                onPress={() =>
                  run(
                    () => backup.backupNow({ overwrite: true }),
                    'Backed up from this phone.',
                  )
                }
                testID="backup-conflict-overwrite"
              />
            </View>
          ) : null}

          <Button
            label="Back up now"
            onPress={() =>
              run(() => backup.backupNow(), 'Your accounts were backed up.')
            }
            testID="backup-now"
          />
          <Button
            label="Change backup passphrase"
            variant="secondary"
            onPress={() => router.push('/backup/change-passphrase')}
            testID="backup-change-passphrase"
          />
          <Button
            label="Restore from backup"
            variant="secondary"
            onPress={() => router.push('/backup/restore')}
            testID="backup-restore"
          />
          {confirmOff ? (
            <View style={{ gap: t.spacing.sm }} testID="backup-off-confirm">
              <AppText>
                Turn off backup? This deletes{' '}
                {count === null
                  ? 'every backup version'
                  : `all ${count} backup version${count === 1 ? '' : 's'}`}{' '}
                from the server. Your accounts stay on this phone.
              </AppText>
              <Button
                label="Turn off and delete backups"
                variant="danger"
                onPress={() =>
                  run(async () => {
                    await backup.disable();
                    setConfirmOff(false);
                  }, 'Backup is off. Your backups were deleted.')
                }
                testID="backup-off-confirm-button"
              />
              <Button
                label="Cancel"
                variant="link"
                onPress={() => setConfirmOff(false)}
              />
            </View>
          ) : (
            <Button
              label="Turn off backup"
              variant="danger"
              onPress={() => setConfirmOff(true)}
              testID="backup-disable"
            />
          )}
        </View>
      ) : null}

      <View style={{ gap: t.spacing.sm }} testID="backup-versions">
        <AppText variant="title">Backup versions on the server</AppText>
        {versions.kind === 'loading' ? (
          <LoadingView label="Loading backup versions" />
        ) : null}
        {versions.kind === 'error' ? (
          <>
            <ErrorBanner
              message={versions.message}
              testID="backup-versions-error"
            />
            <Button
              label="Try again"
              variant="secondary"
              onPress={reloadVersions}
              testID="backup-versions-retry"
            />
          </>
        ) : null}
        {versions.kind === 'loaded' && versions.list.backups.length === 0 ? (
          <AppText variant="muted" testID="backup-versions-empty">
            No backups on the server yet.
          </AppText>
        ) : null}
        {versions.kind === 'loaded'
          ? versions.list.backups.map((b) => (
              <View
                key={b.version}
                testID={`backup-version-${b.version}`}
                style={{
                  padding: t.spacing.sm,
                  borderRadius: t.radius.sm,
                  backgroundColor: t.colors.surface,
                  gap: t.spacing.xs,
                }}
              >
                <AppText>
                  Version {b.version}
                  {b.version === versions.list.latestVersion ? ' (newest)' : ''}
                </AppText>
                <AppText variant="small">
                  {formatDate(b.createdAt)} · {formatSize(b.sizeBytes)}
                  {b.createdByDevice?.displayName
                    ? ` · from ${b.createdByDevice.displayName}`
                    : ''}
                </AppText>
                <Button
                  label={`Restore version ${b.version}`}
                  variant="link"
                  onPress={() =>
                    router.push({
                      pathname: '/backup/restore',
                      params: { version: String(b.version) },
                    })
                  }
                  testID={`backup-version-restore-${b.version}`}
                />
              </View>
            ))
          : null}
        {versions.kind === 'loaded' ? (
          <AppText variant="small">
            The newest {versions.list.keepVersions} versions are kept.
          </AppText>
        ) : null}
      </View>

      <Button
        label="Check backup speed on this phone"
        variant="link"
        onPress={async () => {
          const ms = await benchmarkKdf();
          setSpeed(
            `Opening a backup takes about ${(ms / 1000).toFixed(1)} s on this phone.`,
          );
        }}
        testID="backup-speed"
      />
      {speed ? (
        <AppText variant="small" testID="backup-speed-result">
          {speed}
        </AppText>
      ) : null}
    </Screen>
  );
}

// ------------------------------------------------------ enable / change ----

function PassphraseForm({ mode }: { mode: 'enable' | 'change' }) {
  useSensitiveScreen(`backup-${mode}`);
  const router = useRouter();
  const t = useTheme();
  const user = useAuthStore((s) => s.user);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [errors, setErrors] = useState<{
    passphrase: string | null;
    confirm: string | null;
    ack: string | null;
  }>({
    passphrase: null,
    confirm: null,
    ack: null,
  });
  const [banner, setBanner] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const submit = async () => {
    const backup = services().backup;
    const context = { email: user?.email, name: user?.name };
    const v = validateNewPassphrase(passphrase, confirm, context);
    const next = {
      ...v,
      ack: understood ? null : 'Please confirm that you understand.',
    };
    setErrors(next);
    setBanner(null);
    if (next.passphrase || next.confirm || next.ack || !backup) return;
    setProgress(0);
    try {
      const result =
        mode === 'enable'
          ? await backup.enable(passphrase, {
              context,
              onProgress: setProgress,
            })
          : await backup.changePassphrase(passphrase, {
              context,
              onProgress: setProgress,
            });
      setPassphrase('');
      setConfirm('');
      setDone(
        result.uploaded
          ? mode === 'enable'
            ? 'Backup is on. Your accounts were backed up.'
            : 'Your backup passphrase was changed and a new backup was made.'
          : 'Saved. The backup will upload when you are online (or tap "Back up now").',
      );
    } catch (error) {
      if (isBackupError(error) && error.kind === 'weak_passphrase') {
        setErrors((e) => ({ ...e, passphrase: error.message }));
      } else {
        setBanner(userMessage(error));
      }
    } finally {
      setProgress(null);
    }
  };

  if (done) {
    return (
      <Screen testID={`backup-${mode}-screen`}>
        <EmptyState
          testID={`backup-${mode}-done`}
          title={mode === 'enable' ? 'Backup is on' : 'Passphrase changed'}
          message={done}
          action={
            <Button
              label="Done"
              onPress={() => router.dismissTo('/backup')}
              testID={`backup-${mode}-finish`}
            />
          }
        />
      </Screen>
    );
  }

  return (
    <Screen testID={`backup-${mode}-screen`}>
      <AppText variant="heading">
        {mode === 'enable'
          ? 'Turn on encrypted backup'
          : 'Change backup passphrase'}
      </AppText>
      <View
        testID="backup-warning"
        accessibilityRole="alert"
        style={{
          padding: t.spacing.md,
          borderRadius: t.radius.md,
          backgroundColor: t.colors.warningBg,
          gap: t.spacing.xs,
        }}
      >
        <AppText variant="title" style={{ color: t.colors.warning }}>
          Write this passphrase down
        </AppText>
        <AppText style={{ color: t.colors.warning }}>
          Your backup can only be opened with this passphrase. If you forget it
          and lose this phone, your backup is lost for good: nobody can reset
          it, not Correm and not your administrator.
        </AppText>
      </View>
      {mode === 'change' ? (
        <AppText variant="small">
          New backups use the new passphrase. Older backup versions still open
          with your old passphrase until they are replaced.
        </AppText>
      ) : null}
      <ErrorBanner message={banner} />
      <TextField
        label="Backup passphrase"
        value={passphrase}
        onChangeText={setPassphrase}
        secret
        error={errors.passphrase}
        hint="At least 14 characters. Four or more random words work well."
        testID="backup-passphrase"
      />
      <PassphraseMeter passphrase={passphrase} />
      <TextField
        label="Type the passphrase again"
        value={confirm}
        onChangeText={setConfirm}
        secret
        error={errors.confirm}
        testID="backup-passphrase-confirm"
      />
      <Checkbox
        label="I understand that a forgotten backup passphrase cannot be reset"
        checked={understood}
        onChange={setUnderstood}
        testID="backup-understood"
      />
      {errors.ack ? (
        <AppText variant="error" testID="backup-understood-error">
          {errors.ack}
        </AppText>
      ) : null}
      <KdfProgress fraction={progress} />
      <Button
        label={mode === 'enable' ? 'Turn on backup' : 'Change passphrase'}
        onPress={submit}
        testID={`backup-${mode}-submit`}
      />
    </Screen>
  );
}

export function BackupEnableScreen() {
  return <PassphraseForm mode="enable" />;
}

export function BackupChangePassphraseScreen() {
  return <PassphraseForm mode="change" />;
}

// ------------------------------------------------------------- restore ----

type RestoreStep =
  | { kind: 'passphrase' }
  | { kind: 'choose'; preview: RestorePreview; confirmReplace: boolean }
  | { kind: 'done'; summary: RestoreSummary };

export function BackupRestoreScreen() {
  useSensitiveScreen('backup-restore');
  const router = useRouter();
  const t = useTheme();
  const params = useLocalSearchParams<{ version?: string }>();
  const version =
    params.version && /^\d+$/.test(params.version)
      ? Number(params.version)
      : null;
  const vaultStatus = useVaultStore((s) => s.status);
  const localCount = useVaultStore((s) => s.accounts.length);
  const damaged = vaultStatus === 'error';
  const [passphrase, setPassphrase] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [step, setStep] = useState<RestoreStep>({ kind: 'passphrase' });
  const cancelled = useRef(false);

  // Leaving the screen forgets the unwrapped backup key.
  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
      services().backup?.cancelRestore();
    };
  }, []);

  const backup = services().backup;
  if (!backup) {
    return (
      <Screen testID="backup-restore-screen">
        <EmptyState
          testID="backup-unavailable"
          title="Backup is not available"
          message="Sign in to your OneAuth account to restore a backup."
        />
      </Screen>
    );
  }

  const unlock = async () => {
    setFieldError(null);
    setBanner(null);
    if (passphrase.length === 0) {
      setFieldError('Enter your backup passphrase.');
      return;
    }
    setProgress(0);
    try {
      const preview = await backup.prepareRestore(
        passphrase,
        version,
        setProgress,
      );
      if (cancelled.current) return;
      setPassphrase('');
      setStep({ kind: 'choose', preview, confirmReplace: false });
    } catch (error) {
      if (isBackupError(error) && error.kind === 'wrong_passphrase')
        setFieldError(error.message);
      else setBanner(userMessage(error));
    } finally {
      setProgress(null);
    }
  };

  const restore = async (mode: RestoreMode) => {
    setBanner(null);
    try {
      const summary = await backup.completeRestore(mode, {
        discardUnreadable: damaged,
      });
      setStep({ kind: 'done', summary });
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  if (step.kind === 'done') {
    const s = step.summary;
    return (
      <Screen testID="backup-restore-screen">
        <EmptyState
          testID="backup-restore-done"
          title="Restore finished"
          message={
            s.mode === 'replace'
              ? `Your accounts were replaced with the backup. You now have ${s.total} account${s.total === 1 ? '' : 's'}.`
              : `Added ${s.added} account${s.added === 1 ? '' : 's'}${s.skipped ? `, ${s.skipped} already on this phone` : ''}${s.updated ? `, ${s.updated} updated` : ''}. You now have ${s.total}.`
          }
          action={
            <Button
              label="Done"
              onPress={() => router.dismissTo('/accounts')}
              testID="backup-restore-finish"
            />
          }
        />
      </Screen>
    );
  }

  return (
    <Screen testID="backup-restore-screen">
      <AppText variant="heading">Restore from backup</AppText>
      <ErrorBanner message={banner} testID="backup-restore-error" />
      {damaged ? (
        <InfoBox testID="backup-restore-damaged">
          <AppText>
            The accounts on this phone cannot be opened. Restoring replaces them
            with your backup.
          </AppText>
        </InfoBox>
      ) : null}

      {step.kind === 'passphrase' ? (
        <>
          <AppText>
            {version === null
              ? 'The newest backup'
              : `Backup version ${version}`}{' '}
            will be downloaded. Enter the passphrase you chose when you turned
            on backup.
          </AppText>
          <TextField
            label="Backup passphrase"
            value={passphrase}
            onChangeText={setPassphrase}
            secret
            error={fieldError}
            testID="restore-passphrase"
          />
          <KdfProgress fraction={progress} />
          <Button
            label="Unlock backup"
            onPress={unlock}
            testID="restore-unlock"
          />
          <AppText variant="small">
            Forgot the passphrase? The backup cannot be opened without it. You
            can still add your accounts again from each website.
          </AppText>
        </>
      ) : null}

      {step.kind === 'choose' ? (
        <View style={{ gap: t.spacing.sm }} testID="restore-choose">
          <AppText testID="restore-preview">
            Backup version {step.preview.version} from{' '}
            {formatDate(step.preview.createdAt)} has {step.preview.accountCount}{' '}
            account{step.preview.accountCount === 1 ? '' : 's'}.
          </AppText>
          {damaged ? (
            <Button
              label="Restore this backup"
              onPress={() => restore('replace')}
              testID="restore-replace-confirm"
            />
          ) : step.confirmReplace ? (
            <View style={{ gap: t.spacing.sm }}>
              <AppText>
                Replace the {localCount} account{localCount === 1 ? '' : 's'} on
                this phone with the backup? Accounts that are not in the backup
                will be removed from this phone.
              </AppText>
              <Button
                label="Replace my accounts"
                variant="danger"
                onPress={() => restore('replace')}
                testID="restore-replace-confirm"
              />
              <Button
                label="Cancel"
                variant="link"
                onPress={() => setStep({ ...step, confirmReplace: false })}
              />
            </View>
          ) : (
            <>
              <Button
                label="Add to the accounts on this phone"
                onPress={() => restore('merge')}
                accessibilityHint="Keeps your current accounts and adds the missing ones"
                testID="restore-merge"
              />
              <Button
                label="Replace the accounts on this phone"
                variant="secondary"
                onPress={() => setStep({ ...step, confirmReplace: true })}
                testID="restore-replace"
              />
            </>
          )}
        </View>
      ) : null}
    </Screen>
  );
}
