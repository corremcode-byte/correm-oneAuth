import { MonitorSmartphone, Search, Smartphone, Tablet } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import type { DeviceWithUser } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { ReauthCancelled } from '../auth/reauth-errors';
import { useReauth } from '../auth/ReauthProvider';
import { Button } from '../components/ui/Button';
import { Badge, EmptyState, ErrorState, LoadingBlock, PageHeader } from '../components/ui/Display';
import { SelectField, TextField } from '../components/ui/Field';
import { ConfirmDialog } from '../components/ui/Modal';
import { DataTable, LoadMore, Td } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';
import { usePagedList } from '../hooks/useAsync';
import { useDebounced } from '../hooks/useDebounced';
import { errorMessage } from '../lib/errors';
import { attestationLabel, formatDateTime, hardwareLabel, platformLabel } from '../lib/format';

export function DevicesPage() {
  const { api } = useAuth();
  const toast = useToast();
  const { runSensitive } = useReauth();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [platform, setPlatform] = useState('');
  const [target, setTarget] = useState<DeviceWithUser | null>(null);
  const [busy, setBusy] = useState(false);
  const search = useDebounced(q.trim(), 300);

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      api.devices(
        {
          q: search || undefined,
          status: status || undefined,
          platform: platform || undefined,
          cursor,
          limit: 25,
        },
        signal,
      ),
    [api, search, status, platform],
  );
  const list = usePagedList(fetchPage, `${search}|${status}|${platform}`);

  const revoke = async () => {
    if (!target || busy) return;
    setBusy(true);
    try {
      await runSensitive('Revoking a device', () => api.revokeDevice(target.id));
      toast.show('Device revoked. It erases its OneAuth data when it next connects.');
      setTarget(null);
      list.reload();
    } catch (error) {
      if (!(error instanceof ReauthCancelled)) toast.show(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Enrolled devices"
        description="Hardware-backed keys, app versions and attestation status of every phone."
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative min-w-64 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2.5 left-3 size-4 text-on-surface-variant"
          />
          <TextField
            label="Search devices"
            labelHidden
            type="search"
            placeholder="Owner email, device name or model…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="w-40">
          <SelectField
            label="Status"
            labelHidden
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={[
              { value: 'active', label: 'Active' },
              { value: 'revoked', label: 'Revoked' },
              { value: '', label: 'All' },
            ]}
          />
        </div>
        <div className="w-40">
          <SelectField
            label="Platform"
            labelHidden
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
            options={[
              { value: '', label: 'All platforms' },
              { value: 'android', label: 'Android' },
              { value: 'ios', label: 'iOS' },
            ]}
          />
        </div>
      </div>

      {list.error ? (
        <ErrorState
          title="Failed to load devices"
          message={errorMessage(list.error)}
          onRetry={list.reload}
        />
      ) : null}
      {list.loading && !list.loaded ? <LoadingBlock label="Loading devices" /> : null}
      {list.loaded && list.items.length === 0 && !list.error ? (
        <EmptyState
          icon={<MonitorSmartphone />}
          title="No devices"
          message="Invited users appear here after they register the OneAuth app on their phone."
        />
      ) : null}
      {list.items.length > 0 ? (
        <>
          <DataTable
            caption="Devices"
            columns={[
              { key: 'device', label: 'Device & user' },
              { key: 'os', label: 'OS' },
              { key: 'app', label: 'App version' },
              { key: 'key', label: 'Hardware key' },
              { key: 'att', label: 'Attestation' },
              { key: 'seen', label: 'Last seen' },
              { key: 'action', label: <span className="sr-only">Action</span> },
            ]}
          >
            {list.items.map((d) => (
              <tr key={d.id} className="hover:bg-surface-low/50">
                <Td>
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="flex size-8 items-center justify-center rounded-badge bg-surface-low text-on-surface-variant"
                    >
                      {d.platform === 'ios' ? (
                        <Tablet className="size-4" />
                      ) : (
                        <Smartphone className="size-4" />
                      )}
                    </span>
                    <div>
                      <p className="text-label-lg">{d.displayName ?? d.model ?? 'Device'}</p>
                      <Link
                        to={`/users/${d.user.id}`}
                        className="text-body-sm text-on-surface-variant hover:text-primary hover:underline"
                      >
                        {d.user.email}
                      </Link>
                    </div>
                  </div>
                </Td>
                <Td>{platformLabel(d.platform, d.osVersion)}</Td>
                <Td mono>{d.appVersion ?? '—'}</Td>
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
                  {formatDateTime(d.lastSeenAt)}
                </Td>
                <Td className="text-right">
                  {d.status === 'active' ? (
                    <Button
                      variant="link"
                      size="sm"
                      className="text-error"
                      onClick={() => setTarget(d)}
                      aria-label={`Revoke ${d.displayName ?? d.model ?? 'device'} of ${d.user.email}`}
                    >
                      Revoke
                    </Button>
                  ) : (
                    <Badge tone="error">Revoked</Badge>
                  )}
                </Td>
              </tr>
            ))}
          </DataTable>
          <LoadMore hasMore={list.hasMore} onLoadMore={list.loadMore} loading={list.loadingMore} />
        </>
      ) : null}

      <ConfirmDialog
        open={target !== null}
        title="Revoke device?"
        message={
          target
            ? `${target.displayName ?? target.model ?? 'This device'} of ${target.user.email} loses access at once and erases its OneAuth data when it next connects. The user is emailed.`
            : ''
        }
        confirmLabel="Revoke device"
        busy={busy}
        onCancel={() => setTarget(null)}
        onConfirm={revoke}
      />
    </>
  );
}
