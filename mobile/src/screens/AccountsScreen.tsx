import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, PanResponder, Pressable, View, type AccessibilityActionEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getEnv } from '../config/env';
import { checkClock, isDriftSignificant, useClockStore } from '../otp/drift';
import { formatCode, secondsRemaining } from '../otp/generator';
import { useNowSecond } from '../otp/ticker';
import { copySensitive, CLIPBOARD_CLEAR_SECONDS } from '../security/clipboard';
import { logger } from '../security/logger';
import { useSensitiveScreen } from '../security/screenProtection';
import { services } from '../services/app';
import { useAppStatusStore } from '../stores/appStatusStore';
import { useAuthStore } from '../stores/authStore';
import { useSettingsStore } from '../stores/settingsStore';
import { UNDO_WINDOW_MS, useVaultStore } from '../stores/vaultStore';
import { AppText, Button, EmptyState, ErrorBanner, InfoBox, LoadingView, TextField } from '../ui/components';
import { AccountIcon, CountdownRing, Toast, useToast } from '../ui/otpComponents';
import { useTheme } from '../ui/theme';
import { dragTargetIndex, filterAccounts, moveItem } from '../vault/search';
import type { AccountSummary } from '../vault/types';
import { openVault } from '../vault/useVaultLifecycle';
import { isVaultError } from '../vault/VaultService';

/**
 * Accounts (A5): codes of every saved TOTP/HOTP account. Codes exist only
 * while the vault is unlocked; screenshots are blocked on this screen.
 */
export default function AccountsScreen() {
  useSensitiveScreen('accounts-codes');
  const router = useRouter();
  const t = useTheme();
  const status = useAuthStore((s) => s.status);
  const reset = useAuthStore((s) => s.reset);
  const vaultStatus = useVaultStore((s) => s.status);
  const vaultError = useVaultStore((s) => s.error);
  const accounts = useVaultStore((s) => s.accounts);
  const pendingUndo = useVaultStore((s) => s.pendingUndo);
  const online = useAppStatusStore((s) => s.online);
  const offsetMs = useClockStore((s) => s.offsetMs);
  const showNextCode = useSettingsStore((s) => s.showNextCode);
  const [query, setQuery] = useState('');
  const [reorderMode, setReorderMode] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [toast, showToast] = useToast();

  // Clock drift (doc 4.5): checked when online; offline never warns.
  useEffect(() => {
    let baseUrl: string;
    try {
      baseUrl = getEnv().apiBaseUrl;
    } catch {
      return;
    }
    void checkClock({ baseUrl, online });
  }, [online]);

  // Undo window: after 5 s the deleted account is gone for good.
  useEffect(() => {
    if (!pendingUndo) return undefined;
    const timer = setTimeout(() => {
      services().vault.forgetRemoved(pendingUndo.id);
      useVaultStore.getState().set({ pendingUndo: null });
    }, UNDO_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [pendingUndo]);

  const visible = useMemo(() => filterAccounts(accounts, query), [accounts, query]);

  const copy = useCallback(
    async (code: string) => {
      try {
        await copySensitive(code);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
        showToast(`Code copied. The clipboard is cleared in ${CLIPBOARD_CLEAR_SECONDS} seconds.`);
      } catch (error) {
        logger.warn('Copy failed', { error: error instanceof Error ? error.name : 'unknown' });
        showToast('The code could not be copied.');
      }
    },
    [showToast],
  );

  const move = useCallback(
    async (from: number, to: number) => {
      const ids = moveItem(
        useVaultStore.getState().accounts.map((a) => a.id),
        from,
        to,
      );
      setActionError(null);
      try {
        await services().vault.reorder(ids);
      } catch (error) {
        setActionError(isVaultError(error) ? error.message : 'The new order could not be saved.');
      }
    },
    [],
  );

  const undo = async () => {
    const pending = useVaultStore.getState().pendingUndo;
    if (!pending) return;
    try {
      await services().vault.undoRemove(pending.id);
      useVaultStore.getState().set({ pendingUndo: null });
      showToast(`${pending.label} restored.`);
    } catch (error) {
      useVaultStore.getState().set({ pendingUndo: null });
      setActionError(isVaultError(error) ? error.message : 'The account could not be restored.');
    }
  };

  const openAdd = () => router.push('/add-account');
  const searching = query.trim() !== '';

  const header = (
    <View style={{ gap: t.spacing.md, paddingBottom: t.spacing.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.spacing.sm }}>
        <AppText variant="heading">Accounts</AppText>
        {vaultStatus === 'ready' ? (
          <View style={{ flexDirection: 'row', gap: t.spacing.sm }}>
            {accounts.length > 1 ? (
              <Button
                label={reorderMode ? 'Done' : 'Reorder'}
                variant="secondary"
                disabled={searching}
                onPress={() => setReorderMode((v) => !v)}
                testID="accounts-reorder"
              />
            ) : null}
            <Button label="Add" onPress={openAdd} testID="accounts-add" accessibilityHint="Add an account by QR code or setup key" />
          </View>
        ) : null}
      </View>
      {status === 'local' ? (
        <InfoBox testID="local-mode-banner">
          <AppText>
            Local mode: codes stay on this phone only. Sign in to get backup
            and sign-in approvals.
          </AppText>
          <Button
            label="Sign in"
            variant="link"
            onPress={() => {
              reset();
              router.replace('/sign-in');
            }}
            testID="local-sign-in"
          />
        </InfoBox>
      ) : null}
      {isDriftSignificant(offsetMs) ? (
        <InfoBox testID="drift-banner">
          <AppText>
            Check your phone&apos;s time settings: its clock is {describeOffset(offsetMs!)}. Codes may be
            rejected until you turn on automatic date and time.
          </AppText>
        </InfoBox>
      ) : null}
      {pendingUndo ? (
        <InfoBox testID="undo-banner">
          <AppText>{pendingUndo.label} was removed.</AppText>
          <Button label="Undo" variant="link" onPress={undo} testID="undo-delete" />
        </InfoBox>
      ) : null}
      <ErrorBanner message={actionError} testID="accounts-action-error" />
      {vaultStatus === 'ready' && accounts.length > 0 ? (
        <TextField
          label="Search accounts"
          value={query}
          onChangeText={setQuery}
          placeholder="Issuer or account name"
          returnKeyType="search"
          testID="accounts-search"
        />
      ) : null}
      {reorderMode && !searching ? (
        <AppText variant="small" testID="reorder-hint">
          Drag the handle, or use the arrows, to change the order.
        </AppText>
      ) : null}
    </View>
  );

  let empty: React.ReactElement | undefined;
  if (vaultStatus === 'opening') {
    empty = <LoadingView label="Opening your accounts" />;
  } else if (vaultStatus === 'locked') {
    empty = (
      <EmptyState testID="accounts-locked" title="OneAuth is locked" message="Unlock OneAuth to see your codes." />
    );
  } else if (vaultStatus === 'error') {
    empty = (
      <View style={{ gap: t.spacing.md }} testID="vault-error">
        <ErrorBanner message={vaultError?.message ?? 'Your accounts could not be opened.'} testID="vault-error-message" />
        <AppText variant="small">Nothing was deleted. Restoring from a backup arrives in a later update.</AppText>
        {vaultError?.kind === 'storage' ? (
          <Button label="Try again" variant="secondary" onPress={() => openVault(services().vault)} testID="vault-retry" />
        ) : null}
      </View>
    );
  } else if (accounts.length === 0) {
    empty = (
      <EmptyState
        testID="accounts-empty"
        title="No accounts yet"
        message="Add an account by scanning the QR code a website shows when you turn on 2-step verification."
        action={<Button label="Add account" onPress={openAdd} testID="accounts-empty-add" />}
      />
    );
  } else if (visible.length === 0) {
    empty = (
      <EmptyState testID="accounts-no-match" title="No matching accounts" message={`Nothing matches "${query.trim()}".`} />
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.colors.background }} testID="accounts-screen">
      <FlatList
        data={vaultStatus === 'ready' ? visible : []}
        keyExtractor={(a) => a.id}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        contentContainerStyle={{ padding: t.spacing.lg, gap: t.spacing.sm }}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        windowSize={7}
        renderItem={({ item, index }) => (
          <AccountRow
            account={item}
            index={index}
            count={visible.length}
            reorderMode={reorderMode && !searching}
            showNextCode={showNextCode}
            onCopy={copy}
            onMove={move}
            onEdit={(id) => router.push({ pathname: '/account/[id]', params: { id } })}
          />
        )}
        testID="accounts-list"
      />
      <Toast message={toast} />
    </SafeAreaView>
  );
}

function describeOffset(offsetMs: number): string {
  const seconds = Math.round(Math.abs(offsetMs) / 1000);
  const amount = seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : `${seconds} seconds`;
  return `${amount} ${offsetMs > 0 ? 'behind' : 'ahead'}`;
}

interface RowProps {
  account: AccountSummary;
  index: number;
  count: number;
  reorderMode: boolean;
  showNextCode: boolean;
  onCopy(code: string): Promise<void>;
  onMove(from: number, to: number): Promise<void>;
  onEdit(id: string): void;
}

function rowLabel(a: AccountSummary): string {
  return a.issuer ? `${a.issuer}, ${a.accountName}` : a.accountName;
}

const AccountRow = memo(function AccountRow(props: RowProps) {
  const t = useTheme();
  const { account, reorderMode } = props;
  const [dragY, setDragY] = useState(0);
  const [rowHeight, setRowHeight] = useState(72);
  const { index, count, onMove } = props;

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderMove: (_e, g) => setDragY(g.dy),
        onPanResponderRelease: (_e, g) => {
          setDragY(0);
          const target = dragTargetIndex(index, g.dy, rowHeight, count);
          if (target !== index) void onMove(index, target);
        },
        onPanResponderTerminate: () => setDragY(0),
      }),
    [index, count, onMove, rowHeight],
  );

  const onAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === 'moveUp') void onMove(index, index - 1);
    if (event.nativeEvent.actionName === 'moveDown') void onMove(index, index + 1);
  };

  return (
    <View
      onLayout={(e) => {
        const next = Math.round(e.nativeEvent.layout.height + t.spacing.sm);
        if (next !== rowHeight) setRowHeight(next);
      }}
      testID={`account-row-${account.id}`}
      accessibilityActions={reorderMode ? [{ name: 'moveUp', label: 'Move up' }, { name: 'moveDown', label: 'Move down' }] : undefined}
      onAccessibilityAction={reorderMode ? onAction : undefined}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: t.spacing.md,
        padding: t.spacing.md,
        borderRadius: t.radius.md,
        backgroundColor: t.colors.surface,
        transform: [{ translateY: dragY }],
        zIndex: dragY !== 0 ? 1 : 0,
      }}
    >
      <AccountIcon iconKey={account.iconKey} issuer={account.issuer} accountName={account.accountName} />
      <View style={{ flex: 1, minWidth: 0 }}>
        {account.issuer ? (
          <AppText style={{ fontWeight: '600' }} numberOfLines={1} testID={`account-issuer-${account.id}`}>
            {account.issuer}
          </AppText>
        ) : null}
        <AppText variant="small" numberOfLines={1} testID={`account-name-${account.id}`}>
          {account.accountName}
        </AppText>
        {reorderMode ? null : account.type === 'totp' ? (
          <TotpCode {...props} />
        ) : (
          <HotpCode {...props} />
        )}
      </View>
      {reorderMode ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs }}>
          <SmallButton
            label="▲"
            a11y={`Move ${rowLabel(account)} up`}
            disabled={props.index === 0}
            onPress={() => props.onMove(props.index, props.index - 1)}
            testID={`move-up-${account.id}`}
          />
          <SmallButton
            label="▼"
            a11y={`Move ${rowLabel(account)} down`}
            disabled={props.index === props.count - 1}
            onPress={() => props.onMove(props.index, props.index + 1)}
            testID={`move-down-${account.id}`}
          />
          <View
            {...pan.panHandlers}
            accessible
            accessibilityLabel={`Drag to reorder ${rowLabel(account)}`}
            testID={`drag-handle-${account.id}`}
            style={{ minWidth: t.minTouch, minHeight: t.minTouch, alignItems: 'center', justifyContent: 'center' }}
          >
            <AppText variant="title">≡</AppText>
          </View>
        </View>
      ) : (
        <SmallButton label="⋯" a11y={`Edit ${rowLabel(account)}`} onPress={() => props.onEdit(account.id)} testID={`edit-${account.id}`} />
      )}
    </View>
  );
});

function SmallButton({
  label,
  a11y,
  onPress,
  disabled = false,
  testID,
}: {
  label: string;
  a11y: string;
  onPress: () => void | Promise<void>;
  disabled?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => void onPress()}
      testID={testID}
      style={{
        minWidth: t.minTouch,
        minHeight: t.minTouch,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <AppText variant="title" style={{ color: t.colors.primary }}>
        {label}
      </AppText>
    </Pressable>
  );
}

function TotpCode({ account, showNextCode, onCopy }: RowProps) {
  const t = useTheme();
  const second = useNowSecond();
  let codes: { code: string; nextCode: string } | null = null;
  try {
    codes = services().vault.totpCodes(account.id, second * 1000);
  } catch {
    codes = null; // locked / removed between renders
  }
  if (!codes) return null;
  const remaining = secondsRemaining(second * 1000, account.period);
  const { code, nextCode } = codes;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.md }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Code for ${rowLabel(account)}: ${code.split('').join(' ')}. Tap to copy.`}
        onPress={() => void onCopy(code)}
        testID={`code-${account.id}`}
        style={{ minHeight: t.minTouch, justifyContent: 'center', flexShrink: 1 }}
      >
        <AppText
          style={{
            fontSize: t.font.heading,
            fontWeight: '700',
            letterSpacing: 1,
            color: remaining <= 5 ? t.colors.danger : t.colors.text,
            fontVariant: ['tabular-nums'],
          }}
          testID={`code-text-${account.id}`}
        >
          {formatCode(code)}
        </AppText>
        {showNextCode ? (
          <AppText variant="small" testID={`next-code-${account.id}`}>
            Next: {formatCode(nextCode)}
          </AppText>
        ) : null}
      </Pressable>
      <CountdownRing remaining={remaining} period={account.period} testID={`countdown-${account.id}`} />
    </View>
  );
}

function HotpCode({ account, onCopy }: RowProps) {
  const t = useTheme();
  // Re-read when the vault notifies (accounts array identity changes).
  useVaultStore((s) => s.accounts);
  let code: string | null = null;
  try {
    code = services().vault.hotpCode(account.id);
  } catch {
    code = null;
  }
  const [error, setError] = useState<string | null>(null);
  const next = async () => {
    setError(null);
    try {
      await services().vault.nextHotp(account.id);
    } catch (e) {
      setError(isVaultError(e) ? e.message : 'A new code could not be created.');
    }
  };
  return (
    <View style={{ gap: t.spacing.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={code ? `Code for ${rowLabel(account)}: ${code.split('').join(' ')}. Tap to copy.` : `No code yet for ${rowLabel(account)}`}
          disabled={!code}
          onPress={() => (code ? void onCopy(code) : undefined)}
          testID={`code-${account.id}`}
          style={{ minHeight: t.minTouch, justifyContent: 'center' }}
        >
          <AppText style={{ fontSize: t.font.heading, fontWeight: '700', letterSpacing: 1 }} testID={`code-text-${account.id}`}>
            {code ? formatCode(code) : '••• •••'}
          </AppText>
        </Pressable>
        <Button
          label={code ? 'Next code' : 'Get code'}
          variant="secondary"
          onPress={next}
          accessibilityHint="Creates a new one-time code. Each code works once."
          testID={`hotp-next-${account.id}`}
        />
      </View>
      {error ? (
        <AppText variant="error" testID={`hotp-error-${account.id}`}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}
