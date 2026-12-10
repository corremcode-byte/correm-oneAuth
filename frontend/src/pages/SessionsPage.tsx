import { UserCog } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { AdminSessionView } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../components/ui/Button';
import { Badge, EmptyState, ErrorState, LoadingBlock, PageHeader } from '../components/ui/Display';
import { ConfirmDialog } from '../components/ui/Modal';
import { DataTable, Td } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';
import { useAsync } from '../hooks/useAsync';
import { errorMessage } from '../lib/errors';
import { formatDateTime } from '../lib/format';

type Pending = { kind: 'one'; session: AdminSessionView } | { kind: 'others' } | null;

export function SessionsPage() {
  const { api } = useAuth();
  const toast = useToast();
  const load = useCallback((signal: AbortSignal) => api.sessions(signal), [api]);
  const { data, error, loading, reload } = useAsync(load, 'sessions');
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const sessions = data?.sessions ?? [];
  const others = sessions.filter((s) => !s.isCurrent);

  const revoke = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const targets = pending.kind === 'one' ? [pending.session] : others;
      for (const s of targets) await api.revokeSession(s.id);
      toast.show(targets.length === 1 ? 'Session revoked.' : `${targets.length} sessions revoked.`);
      setPending(null);
      reload();
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Active admin sessions"
        description="Signed-in admin console sessions of every superadmin. Revoking one signs that browser out at once."
        actions={
          <Button
            variant="danger"
            disabled={others.length === 0}
            onClick={() => setPending({ kind: 'others' })}
          >
            Revoke all other sessions
          </Button>
        }
      />
      {error ? (
        <ErrorState
          title="Failed to load sessions"
          message={errorMessage(error)}
          onRetry={reload}
        />
      ) : null}
      {!data && loading ? <LoadingBlock label="Loading sessions" rows={3} /> : null}
      {data && sessions.length === 0 ? (
        <EmptyState
          icon={<UserCog />}
          title="No active sessions"
          message="Nobody is signed in to the admin console."
        />
      ) : null}
      {sessions.length > 0 ? (
        <DataTable
          caption="Admin sessions"
          columns={[
            { key: 'admin', label: 'Administrator' },
            { key: 'client', label: 'Client' },
            { key: 'ip', label: 'IP' },
            { key: 'how', label: 'Approved by' },
            { key: 'started', label: 'Started' },
            { key: 'action', label: <span className="sr-only">Action</span> },
          ]}
        >
          {sessions.map((s) => (
            <tr key={s.id}>
              <Td>
                <p className="flex items-center gap-2 text-label-lg">
                  {s.user.name ?? s.user.email}
                  {s.isCurrent ? <Badge tone="success">Current</Badge> : null}
                </p>
                <p className="text-body-sm text-on-surface-variant">{s.user.email}</p>
              </Td>
              <Td>{s.browser}</Td>
              <Td mono>{s.ip ?? '—'}</Td>
              <Td>
                {s.authMethod === 'recovery_code'
                  ? 'Recovery code + email'
                  : (s.approvedByDevice?.name ?? 'Phone')}
              </Td>
              <Td className="text-body-sm text-on-surface-variant tabular-nums">
                {formatDateTime(s.createdAt)}
              </Td>
              <Td className="text-right">
                {s.isCurrent ? (
                  <span className="text-body-sm text-on-surface-variant">Active now</span>
                ) : (
                  <Button
                    variant="link"
                    size="sm"
                    className="text-error"
                    onClick={() => setPending({ kind: 'one', session: s })}
                  >
                    Revoke
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </DataTable>
      ) : null}
      <ConfirmDialog
        open={pending !== null}
        title={pending?.kind === 'others' ? 'Revoke all other sessions?' : 'Revoke session?'}
        message={
          pending?.kind === 'one'
            ? `${pending.session.user.email} (${pending.session.browser}) is signed out of the admin console at once.`
            : `${others.length} other session${others.length === 1 ? '' : 's'} will be signed out at once. Your current session stays.`
        }
        confirmLabel={pending?.kind === 'others' ? 'Revoke all others' : 'Revoke session'}
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={revoke}
      />
    </>
  );
}
