import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { ArrowDown, ArrowUp, GripVertical, KeyRound, Lock, MoreVertical, Plus, RefreshCw, ShieldCheck, WifiOff } from 'lucide-react-native';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, FlatList, PanResponder, Platform, Pressable, View, type AccessibilityActionEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getEnv } from '../config/env';
import { checkClock, isDriftSignificant, useClockStore } from '../otp/drift';
import { formatCode, secondsRemaining } from '../otp/generator';
import { useReducedMotion } from '../otp/ringClock';
import { useNowSecond } from '../otp/ticker';
import { copySensitive, CLIPBOARD_CLEAR_SECONDS } from '../security/clipboard';
import { logger } from '../security/logger';
import { useSensitiveScreen } from '../security/screenProtection';
import { services } from '../services/app';
import { useAppStatusStore } from '../stores/appStatusStore';
import { useAuthStore } from '../stores/authStore';
import { useSettingsStore } from '../stores/settingsStore';
import { UNDO_WINDOW_MS, useVaultStore } from '../stores/vaultStore';
import { AppText, Button, EmptyState, ErrorBanner, InfoBox } from '../ui/components';
import { IntegrityBanner } from '../ui/IntegrityBanner';
import { Card, CodeCardSkeleton, Fab, IconButton, SearchField } from '../ui/kit';
import { AccountIcon, COUNTDOWN_WARNING_SECONDS, CountdownRing, Toast, useToast } from '../ui/otpComponents';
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
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: t.spacing.sm }}>
        <View style={{ gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={16} color={t.colors.primary} strokeWidth={2} />
            <AppText variant="small" style={{ fontFamily: t.family.semibold, color: t.colors.primary }}>
              Correm OneAuth
            </AppText>
          </View>
          <AppText variant="heading">Codes</AppText>
          {online ? null : (
            <View
              testID="accounts-offline-pill"
              accessible
              accessibilityLabel="Offline. Codes still work."
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                alignSelf: 'flex-start',
                gap: 6,
                marginTop: 4,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: t.radius.full,
                backgroundColor: t.colors.warningBg,
              }}
            >
              <WifiOff size={14} color={t.colors.warning} strokeWidth={2} />
              <AppText variant="small" style={{ color: t.colors.warning, fontFamily: t.family.semibold, fontSize: 12 }}>
                Offline - codes still work
              </AppText>
            </View>
          )}
        </View>
        {vaultStatus === 'ready' && accounts.length > 1 ? (
          <Button
            label={reorderMode ? 'Done' : 'Reorder'}
            variant="secondary"
            disabled={searching}
            onPress={() => setReorderMode((v) => !v)}
            testID="accounts-reorder"
          />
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
      <IntegrityBanner />
      {isDriftSignificant(offsetMs) ? (
        <InfoBox testID="drift-banner" tone="warning">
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
        <SearchField
          label="Search accounts"
          value={query}
          onChangeText={setQuery}
          placeholder="Search accounts or services"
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
    empty = (
      <View testID="loading" accessible accessibilityLabel="Opening your accounts" style={{ gap: t.spacing.gutter }}>
        <CodeCardSkeleton />
        <CodeCardSkeleton />
        <CodeCardSkeleton />
      </View>
    );
  } else if (vaultStatus === 'locked') {
    empty = (
      <EmptyState
        testID="accounts-locked"
        title="OneAuth is locked"
        message="Unlock OneAuth to see your codes."
        icon={<Lock size={32} color={t.colors.primary} strokeWidth={1.75} />}
      />
    );
  } else if (vaultStatus === 'error') {
    empty = (
      <View style={{ gap: t.spacing.md }} testID="vault-error">
        <ErrorBanner message={vaultError?.message ?? 'Your accounts could not be opened.'} testID="vault-error-message" />
        <AppText variant="small">
          Nothing was deleted.
          {vaultError?.kind === 'storage'
            ? ''
            : status === 'signedIn'
              ? ' If backup was on, you can restore your accounts from your encrypted backup.'
              : ' Sign in to your OneAuth account to restore them from your encrypted backup.'}
        </AppText>
        {vaultError?.kind === 'storage' ? (
          <Button label="Try again" variant="secondary" onPress={() => openVault(services().vault)} testID="vault-retry" />
        ) : status === 'signedIn' ? (
          <Button label="Restore from backup" onPress={() => router.push('/backup/restore')} testID="vault-restore" />
        ) : null}
      </View>
    );
  } else if (accounts.length === 0) {
    empty = (
      <EmptyState
        testID="accounts-empty"
        title="No accounts yet"
        message="Add an account by scanning the QR code a website shows when you turn on 2-step verification."
        icon={<KeyRound size={32} color={t.colors.primary} strokeWidth={1.75} />}
        action={
          <Button
            label="Add account"
            onPress={openAdd}
            testID="accounts-empty-add"
            icon={<Plus size={18} color={t.colors.onPrimary} strokeWidth={2.25} />}
          />
        }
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
        contentContainerStyle={{ padding: t.spacing.page, paddingBottom: 112, gap: t.spacing.gutter }}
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
      {vaultStatus === 'ready' ? (
        <Fab
          icon={<Plus size={26} color={t.colors.onPrimary} strokeWidth={2.25} />}
          label="Add"
          onPress={openAdd}
          testID="accounts-add"
          accessibilityHint="Add an account by QR code or setup key"
        />
      ) : null}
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

  const identity = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.gutter, flex: 1, minWidth: 0 }}>
      <AccountIcon iconKey={account.iconKey} issuer={account.issuer} accountName={account.accountName} />
      <View style={{ flex: 1, minWidth: 0 }}>
        {account.issuer ? (
          <AppText variant="label" style={{ fontSize: 16 }} numberOfLines={1} testID={`account-issuer-${account.id}`}>
            {account.issuer}
          </AppText>
        ) : null}
        <AppText variant="small" numberOfLines={1} testID={`account-name-${account.id}`}>
          {account.accountName}
        </AppText>
        {account.type === 'hotp' && !reorderMode ? (
          <AppText variant="small" numberOfLines={1} testID={`hotp-counter-${account.id}`} style={{ fontVariant: ['tabular-nums'] }}>
            Counter-based · #{account.counter}
          </AppText>
        ) : null}
      </View>
    </View>
  );
  const edit = (
    <IconButton
      icon={<MoreVertical size={20} color={t.colors.textMuted} strokeWidth={1.75} />}
      label={`Edit ${rowLabel(account)}`}
      variant="plain"
      onPress={() => props.onEdit(account.id)}
      testID={`edit-${account.id}`}
    />
  );

  return (
    <View
      onLayout={(e) => {
        const next = Math.round(e.nativeEvent.layout.height + t.spacing.gutter);
        if (next !== rowHeight) setRowHeight(next);
      }}
      testID={`account-row-${account.id}`}
      accessibilityActions={reorderMode ? [{ name: 'moveUp', label: 'Move up' }, { name: 'moveDown', label: 'Move down' }] : undefined}
      onAccessibilityAction={reorderMode ? onAction : undefined}
      style={{ transform: [{ translateY: dragY }], zIndex: dragY !== 0 ? 1 : 0 }}
    >
      {reorderMode ? (
        <Card tone={dragY !== 0 ? 'primary' : 'default'} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12 }}>
          {identity}
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <IconButton
              icon={<ArrowUp size={20} color={t.colors.primary} strokeWidth={2} />}
              label={`Move ${rowLabel(account)} up`}
              variant="plain"
              disabled={props.index === 0}
              onPress={() => void props.onMove(props.index, props.index - 1)}
              testID={`move-up-${account.id}`}
            />
            <IconButton
              icon={<ArrowDown size={20} color={t.colors.primary} strokeWidth={2} />}
              label={`Move ${rowLabel(account)} down`}
              variant="plain"
              disabled={props.index === props.count - 1}
              onPress={() => void props.onMove(props.index, props.index + 1)}
              testID={`move-down-${account.id}`}
            />
            <View
              {...pan.panHandlers}
              accessible
              accessibilityLabel={`Drag to reorder ${rowLabel(account)}`}
              testID={`drag-handle-${account.id}`}
              style={{ minWidth: t.minTouch, minHeight: t.minTouch, alignItems: 'center', justifyContent: 'center' }}
            >
              <GripVertical size={22} color={t.colors.textMuted} />
            </View>
          </View>
        </Card>
      ) : account.type === 'totp' ? (
        <TotpCard {...props} identity={identity} edit={edit} />
      ) : (
        <HotpCard {...props} identity={identity} edit={edit} />
      )}
    </View>
  );
});

interface CardProps extends RowProps {
  identity: React.ReactElement;
  edit: React.ReactElement;
}

/** Scale "pulse" on the code when a new period starts (skipped with reduce motion). */
function usePulse(key: number): Animated.Value {
  const reduced = useReducedMotion();
  const [scale] = useState(() => new Animated.Value(1));
  const last = useRef(key);
  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    if (reduced) return;
    const native = Platform.OS !== 'web';
    Animated.sequence([
      Animated.timing(scale, { toValue: 1.05, duration: 120, useNativeDriver: native }),
      Animated.timing(scale, { toValue: 1, duration: 180, useNativeDriver: native }),
    ]).start();
  }, [key, reduced, scale]);
  return scale;
}

/** TOTP code card (Stitch hero): identity + countdown, big tabular digits. */
function TotpCard({ account, showNextCode, onCopy, identity, edit }: CardProps) {
  const t = useTheme();
  const second = useNowSecond();
  const scale = usePulse(Math.floor(second / account.period));
  let codes: { code: string; nextCode: string } | null = null;
  try {
    codes = services().vault.totpCodes(account.id, second * 1000);
  } catch {
    codes = null; // locked / removed between renders
  }
  if (!codes) return null;
  const remaining = secondsRemaining(second * 1000, account.period);
  const warning = remaining <= COUNTDOWN_WARNING_SECONDS;
  const { code, nextCode } = codes;
  return (
    <Card tone={warning ? 'danger' : 'default'}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
        {identity}
        <CountdownRing remaining={remaining} period={account.period} testID={`countdown-${account.id}`} />
        {edit}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Code for ${rowLabel(account)}: ${code.split('').join(' ')}. Tap to copy.`}
        onPress={() => void onCopy(code)}
        testID={`code-${account.id}`}
        style={({ pressed }) => ({ minHeight: t.minTouch, justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}
      >
        <Animated.View style={{ transform: [{ scale }], alignSelf: 'flex-start' }}>
          <AppText
            variant="code"
            style={{ color: warning ? t.colors.danger : t.colors.text }}
            testID={`code-text-${account.id}`}
          >
            {formatCode(code)}
          </AppText>
        </Animated.View>
        {showNextCode ? (
          <AppText variant="small" testID={`next-code-${account.id}`} style={{ fontVariant: ['tabular-nums'] }}>
            Next: {formatCode(nextCode)}
          </AppText>
        ) : null}
      </Pressable>
    </Card>
  );
}

/** HOTP code card: counter-based, "Next code" creates a new one. */
function HotpCard({ account, onCopy, identity, edit }: CardProps) {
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
      void Haptics.selectionAsync().catch(() => undefined);
    } catch (e) {
      setError(isVaultError(e) ? e.message : 'A new code could not be created.');
    }
  };
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
        {identity}
        {edit}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.spacing.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={code ? `Code for ${rowLabel(account)}: ${code.split('').join(' ')}. Tap to copy.` : `No code yet for ${rowLabel(account)}`}
          disabled={!code}
          onPress={() => (code ? void onCopy(code) : undefined)}
          testID={`code-${account.id}`}
          style={{ minHeight: t.minTouch, justifyContent: 'center', flexShrink: 1 }}
        >
          <AppText
            variant="code"
            style={code ? undefined : { color: t.colors.textMuted }}
            testID={`code-text-${account.id}`}
          >
            {code ? formatCode(code) : '••• •••'}
          </AppText>
        </Pressable>
        <Button
          label={code ? 'Next code' : 'Get code'}
          variant="secondary"
          onPress={next}
          accessibilityHint="Creates a new one-time code. Each code works once."
          testID={`hotp-next-${account.id}`}
          icon={<RefreshCw size={16} color={t.colors.primary} strokeWidth={2} />}
        />
      </View>
      {error ? (
        <AppText variant="error" testID={`hotp-error-${account.id}`}>
          {error}
        </AppText>
      ) : null}
    </Card>
  );
}
