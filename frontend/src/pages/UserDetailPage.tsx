import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { AdminUser, Device } from '../api/types';
import { useAuth, useSession } from '../auth/AuthProvider';
import { ReauthCancelled } from '../auth/reauth-errors';
import { useReauth } from '../auth/ReauthProvider';
import { Button } from '../components/ui/Button';
import { Badge, Card, EmptyState, ErrorState, LoadingBlock } from '../components/ui/Display';
import { ConfirmDialog } from '../components/ui/Modal';
import { DataTable, LoadMore, Td } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';
import { useAsync, usePagedList } from '../hooks/useAsync';
import { errorCode, errorMessage } from '../lib/errors';
import {
  attestationLabel,
  formatDate,
  formatDateTime,
  hardwareLabel,
  initials,
  platformLabel,
} from '../lib/format';
import { eventLabel, resultTone } from './audit-labels';
import { recoveryStatusTone } from './recovery-labels';
import { roleLabel, userStatusLabel, userStatusTone } from './users-labels';

type TabId = 'devices' | 'sessions' | 'audit' | 'recovery';
type PendingAction =
  { kind: 'disable' | 'enable' | 'unlock' | 'signout' } | { kind: 'revoke'; device: Device } | null;

export function NotFoundUser() {
  return (
    <EmptyState
      icon={<ShieldCheck />}
      title="User not found"
      message="This account does not exist or was removed."
      action={
        <Link to="/users" className="text-label-lg text-primary hover:underline">
          Back to users
        </Link>
      }
    />
  );
}

function DevicesTab({ userId, onRevoke }: { userId: string; onRevoke: (d: Device) => void }) {
  const { api } = useAuth();
  const load = useCallback((signal: AbortSignal) => api.userDevices(userId, signal), [api, userId]);
  const { data, error, loading, reload } = useAsync(load, `devices-${userId}`);
  if (error)
    return (
      <ErrorState title="Failed to load devices" message={errorMessage(error)} onRetry={reload} />
    );
  if (!data && loading) return <LoadingBlock label="Loading devices" rows={2} />;
  const devices = data?.devices ?? [];
  if (devices.length === 0)
    return (
      <p className="text-body-md text-on-surface-variant">No devices registered for this user.</p>
    );
  return (
    <DataTable
      caption="Devices of this user"
      columns={[
        { key: 'device', label: 'Device' },
        { key: 'key', label: 'Hardware key' },
        { key: 'att', label: 'Attestation' },
        { key: 'seen', label: 'Last seen' },
        { key: 'action', label: <span className="sr-only">Action</span> },
      ]}
    >
      {devices.map((d) => (
        <tr key={d.id}>
          <Td>
            <p className="text-label-lg">{d.displayName ?? d.model ?? 'Device'}</p>
            <p className="text-body-sm text-on-surface-variant">
              {platformLabel(d.platform, d.osVersion)}
              {d.appVersion ? ` (v${d.appVersion})` : ''}
            </p>
          </Td>
          <Td>
            <Badge tone="primary">{hardwareLabel(d.keyHardwareLevel)}</Badge>
          </Td>
          <Td>
            <Badge
              tone={
                d.attestationStatus === 'passed'
                  ? 'success'
                  : d.attestationStatus === 'failed'
                    ? 'error'
                    : 'neutral'
              }
            >
              {attestationLabel(d.attestationStatus)}
            </Badge>
          </Td>
          <Td className="text-body-sm text-on-surface-variant tabular-nums">
            {d.status === 'revoked'
              ? `Revoked ${formatDate(d.revokedAt)}`
              : formatDateTime(d.lastSeenAt)}
          </Td>
          <Td className="text-right">
            {d.status === 'active' ? (
              <Button variant="link" size="sm" className="text-error" onClick={() => onRevoke(d)}>
                Revoke
              </Button>
            ) : (
              <Badge tone="error">Revoked</Badge>
            )}
          </Td>
        </tr>
      ))}
    </DataTable>
  );
}

function SessionsTab({ detail }: { detail: NonNullable<ReturnType<typeof useDetail>['data']> }) {
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="app-sessions" className="flex flex-col gap-3">
        <h3 id="app-sessions" className="text-title-md">
          Phone sessions
        </h3>
        {detail.appSessions.length === 0 ? (
          <p className="text-body-md text-on-surface-variant">No signed-in phones.</p>
        ) : (
          <DataTable
            caption="Phone sessions"
            columns={[
              { key: 'device', label: 'Device' },
              { key: 'since', label: 'Signed in' },
              { key: 'used', label: 'Last refresh' },
              { key: 'exp', label: 'Expires' },
            ]}
          >
            {detail.appSessions.map((s) => (
              <tr key={s.deviceId}>
                <Td>
                  {s.deviceName}{' '}
                  <span className="text-on-surface-variant">· {platformLabel(s.platform)}</span>
                </Td>
                <Td className="tabular-nums">{formatDateTime(s.createdAt)}</Td>
                <Td className="tabular-nums">{formatDateTime(s.lastUsedAt)}</Td>
                <Td className="tabular-nums">{formatDateTime(s.expiresAt)}</Td>
              </tr>
            ))}
          </DataTable>
        )}
      </section>
      <section aria-labelledby="admin-sessions" className="flex flex-col gap-3">
        <h3 id="admin-sessions" className="text-title-md">
          Admin console sessions
        </h3>
        {detail.adminSessions.length === 0 ? (
          <p className="text-body-md text-on-surface-variant">No active admin console sessions.</p>
        ) : (
          <DataTable
            caption="Admin console sessions"
            columns={[
              { key: 'client', label: 'Client' },
              { key: 'ip', label: 'IP' },
              { key: 'exp', label: 'Expires' },
            ]}
          >
            {detail.adminSessions.map((s) => (
              <tr key={s.id}>
                <Td>{s.browser}</Td>
                <Td mono>{s.ip ?? '—'}</Td>
                <Td className="tabular-nums">{formatDateTime(s.absoluteExpiresAt)}</Td>
              </tr>
            ))}
          </DataTable>
        )}
      </section>
    </div>
  );
}

function AuditTab({ userId }: { userId: string }) {
  const { api } = useAuth();
  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      api.audit({ userId, cursor, limit: 20 }, signal),
    [api, userId],
  );
  const list = usePagedList(fetchPage, `audit-${userId}`);
  if (list.error)
    return (
      <ErrorState
        title="Failed to load activity"
        message={errorMessage(list.error)}
        onRetry={list.reload}
      />
    );
  if (!list.loaded) return <LoadingBlock label="Loading activity" rows={3} />;
  if (list.items.length === 0)
    return <p className="text-body-md text-on-surface-variant">No activity recorded.</p>;
  return (
    <div className="flex flex-col gap-3">
      <ol className="divide-y divide-outline-variant rounded-card border border-outline-variant">
        {list.items.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="flex items-center gap-2 text-body-md">
              <Badge tone={resultTone(e.result)}>{e.result}</Badge>
              {eventLabel(e.eventType)}
            </span>
            <span className="text-body-sm text-on-surface-variant tabular-nums">
              {formatDateTime(e.occurredAt)}
            </span>
          </li>
        ))}
      </ol>
      <LoadMore hasMore={list.hasMore} onLoadMore={list.loadMore} loading={list.loadingMore} />
    </div>
  );
}

function RecoveryTab({ userId, email }: { userId: string; email: string }) {
  const { api } = useAuth();
  const load = useCallback(
    (signal: AbortSignal) => api.recoveryRequests({ userId, limit: 50 }, signal),
    [api, userId],
  );
  const { data, error, reload } = useAsync(load, `recovery-${userId}`);
  if (error)
    return (
      <ErrorState
        title="Failed to load recovery history"
        message={errorMessage(error)}
        onRetry={reload}
      />
    );
  if (!data) return <LoadingBlock label="Loading recovery history" rows={2} />;
  if (data.items.length === 0)
    return (
      <EmptyState
        icon={<ShieldCheck />}
        title="No recovery history"
        message={`${email} has no pending or past assisted-recovery requests.`}
      />
    );
  return (
    <ol className="divide-y divide-outline-variant rounded-card border border-outline-variant">
      {data.items.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <span className="flex items-center gap-2">
            <Badge tone={recoveryStatusTone(r.status)}>{r.status}</Badge>
            <span className="text-body-md">{r.reason ?? 'No reason given'}</span>
          </span>
          <span className="text-body-sm text-on-surface-variant tabular-nums">
            {formatDateTime(r.requestedAt)}
          </span>
        </li>
      ))}
    </ol>
  );
}

function useDetail(id: string) {
  const { api } = useAuth();
  const load = useCallback((signal: AbortSignal) => api.user(id, signal), [api, id]);
  return useAsync(load, `user-${id}`);
}

const ACTION_COPY: Record<
  'disable' | 'enable' | 'unlock' | 'signout',
  { title: string; label: string; body: (u: AdminUser) => string }
> = {
  disable: {
    title: 'Disable user?',
    label: 'Disable user',
    body: (u) =>
      `${u.email} can no longer sign in. All their phones are revoked and every session ends immediately. You can enable the account again later.`,
  },
  enable: {
    title: 'Enable user?',
    label: 'Enable user',
    body: (u) => `${u.email} can sign in again.`,
  },
  unlock: {
    title: 'Unlock user?',
    label: 'Unlock',
    body: (u) => `Clears the failed sign-in counter and lockout of ${u.email}.`,
  },
  signout: {
    title: 'Force sign-out?',
    label: 'Force sign-out',
    body: (u) =>
      `Ends every phone session and admin console session of ${u.email}. Their phones stay registered but must sign in again.`,
  },
};

export function UserDetailPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const me = useSession();
  const toast = useToast();
  const { runSensitive } = useReauth();
  const detail = useDetail(id);
  const [tab, setTab] = useState<TabId>('devices');
  const [pending, setPending] = useState<PendingAction>(null);
  const [busy, setBusy] = useState(false);
  const [devicesVersion, setDevicesVersion] = useState(0);
  const [now] = useState(() => Date.now());

  if (detail.error && errorCode(detail.error) === 'NOT_FOUND') return <NotFoundUser />;
  if (detail.error && !detail.data)
    return (
      <ErrorState
        title="Failed to load the user"
        message={errorMessage(detail.error)}
        onRetry={detail.reload}
      />
    );
  if (!detail.data) return <LoadingBlock label="Loading user" />;

  const { user } = detail.data;
  const isSelf = user.id === me.user.id;
  const locked =
    user.status === 'locked' || (user.lockedUntil !== null && Date.parse(user.lockedUntil) > now);

  const confirm = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      if (pending.kind === 'revoke') {
        await runSensitive('Revoking a device', () => api.revokeDevice(pending.device.id));
        toast.show('Device revoked. It will erase its OneAuth data when it next connects.');
        setDevicesVersion((v) => v + 1);
      } else if (pending.kind === 'signout') {
        const res = await runSensitive('Force sign-out', () => api.forceSignout(user.id));
        toast.show(
          `Signed out of ${res.revokedAppSessions} phone and ${res.revokedAdminSessions} console sessions.`,
        );
      } else if (pending.kind === 'disable') {
        await runSensitive('Disabling a user', () => api.setUserStatus(user.id, 'disable'));
        toast.show(`${user.email} is disabled.`);
      } else {
        await api.setUserStatus(user.id, pending.kind);
        toast.show(
          pending.kind === 'enable' ? `${user.email} is enabled.` : `${user.email} is unlocked.`,
        );
      }
      setPending(null);
      detail.reload();
    } catch (error) {
      if (!(error instanceof ReauthCancelled)) toast.show(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const copy = pending && pending.kind !== 'revoke' ? ACTION_COPY[pending.kind] : null;

  return (
    <>
      <Link
        to="/users"
        className="inline-flex items-center gap-1.5 text-label-lg text-on-surface-variant hover:text-on-surface"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to users
      </Link>
      <Card className="flex flex-wrap items-center justify-between gap-6 p-6">
        <div className="flex items-center gap-4">
          <span className="flex size-14 items-center justify-center rounded-full bg-primary text-title-lg text-on-primary">
            {initials(user.name, user.email)}
          </span>
          <div>
            <h1 className="flex flex-wrap items-center gap-3 text-headline-md">
              {user.name ?? user.email}
              <Badge tone={userStatusTone(locked ? 'locked' : user.status)}>
                {userStatusLabel(user.status, user.lockedUntil)}
              </Badge>
            </h1>
            <p className="text-body-md text-on-surface-variant">
              {user.email} · {roleLabel(user.role)}
            </p>
            <p className="font-mono text-mono-sm text-on-surface-variant">
              UID: {user.id} · Created {formatDate(user.createdAt)} ·{' '}
              {detail.data.recoveryCodesLeft} recovery codes left
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setPending({ kind: 'signout' })}>
            Force sign-out
          </Button>
          {locked ? (
            <Button
              variant="secondary"
              onClick={() => setPending({ kind: 'unlock' })}
              disabled={isSelf}
            >
              Unlock
            </Button>
          ) : null}
          {user.status === 'disabled' ? (
            <Button onClick={() => setPending({ kind: 'enable' })}>Enable user</Button>
          ) : (
            <Button
              variant="danger"
              onClick={() => setPending({ kind: 'disable' })}
              disabled={isSelf || user.status === 'deleted'}
              title={isSelf ? 'You cannot disable your own account' : undefined}
            >
              Disable user
            </Button>
          )}
        </div>
      </Card>

      <Tabs
        label="User details"
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'devices', label: `Devices (${user.activeDevices})` },
          {
            id: 'sessions',
            label: `Sessions (${detail.data.appSessions.length + detail.data.adminSessions.length})`,
          },
          { id: 'audit', label: 'Audit activity' },
          { id: 'recovery', label: 'Recovery' },
        ]}
      >
        {tab === 'devices' ? (
          <DevicesTab
            key={devicesVersion}
            userId={user.id}
            onRevoke={(device) => setPending({ kind: 'revoke', device })}
          />
        ) : null}
        {tab === 'sessions' ? <SessionsTab detail={detail.data} /> : null}
        {tab === 'audit' ? <AuditTab userId={user.id} /> : null}
        {tab === 'recovery' ? <RecoveryTab userId={user.id} email={user.email} /> : null}
      </Tabs>

      <ConfirmDialog
        open={pending !== null}
        title={pending?.kind === 'revoke' ? 'Revoke device?' : (copy?.title ?? '')}
        message={
          pending?.kind === 'revoke'
            ? `${pending.device.displayName ?? pending.device.model ?? 'This device'} loses access at once and erases its OneAuth data when it next connects. The user is emailed.`
            : copy
              ? copy.body(user)
              : ''
        }
        confirmLabel={pending?.kind === 'revoke' ? 'Revoke device' : (copy?.label ?? 'Confirm')}
        tone={pending?.kind === 'enable' || pending?.kind === 'unlock' ? 'primary' : 'danger'}
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={confirm}
      />
    </>
  );
}
