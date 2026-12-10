import {
  Activity,
  Ban,
  Radar,
  CheckCircle2,
  Hourglass,
  KeyRound,
  MonitorSmartphone,
  ShieldAlert,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { useCallback } from 'react';
import { Link } from 'react-router';
import type { AdminAlert, AuditItem } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { ApprovalsChart } from '../components/ApprovalsChart';
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  StatCard,
} from '../components/ui/Display';
import { DataTable, Td } from '../components/ui/Table';
import { useAsync } from '../hooks/useAsync';
import { errorMessage } from '../lib/errors';
import { formatDateTime, formatNumber, formatRelative } from '../lib/format';
import { eventLabel, resultTone } from './audit-labels';

/** Phase 7: human names of the risk rules (backend RISK_RULES). */
const RISK_RULE_LABELS: Record<string, string> = {
  credential_stuffing: 'Credential stuffing',
  impossible_travel: 'Unusual network change',
  device_burst: 'Many new devices',
  approval_denials: 'Many denied approvals',
  refresh_token_reuse: 'Refresh-token reuse',
};

function RiskAlertCard({ alert }: { alert: AdminAlert }) {
  const title = RISK_RULE_LABELS[alert.rule ?? ''] ?? 'Risk rule triggered';
  return (
    <article className="flex flex-col gap-2 rounded-control border border-error/30 bg-error-container/40 p-3.5 text-on-error-container">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-label-md">
          <Radar aria-hidden="true" className="size-4" />
          {title}
        </span>
        <span className="font-mono text-mono-sm text-on-surface-variant">
          {formatRelative(alert.occurredAt)}
        </span>
      </div>
      <p className="text-body-sm text-on-surface">
        {alert.summary ? `${alert.summary}. ` : ''}
        {alert.email ? (
          <>
            Account: <span className="font-medium">{alert.email}</span>
            {alert.ip ? ` (last IP ${alert.ip})` : ''}.
          </>
        ) : alert.ip ? (
          `Source IP ${alert.ip}.`
        ) : null}
      </p>
      <div className="flex items-center gap-3 pt-1">
        {alert.userId ? (
          <Link
            to={`/users/${alert.userId}`}
            className="text-label-md text-primary hover:underline"
          >
            Inspect user
          </Link>
        ) : null}
        <Link
          to={`/audit${alert.userId ? `?userId=${alert.userId}` : ''}`}
          className="text-label-md text-primary hover:underline"
        >
          View audit events
        </Link>
      </div>
    </article>
  );
}

function AlertCard({ alert }: { alert: AdminAlert }) {
  if (alert.kind === 'risk') return <RiskAlertCard alert={alert} />;
  const style =
    alert.kind === 'token_reuse'
      ? 'border-error/30 bg-error-container/40 text-on-error-container'
      : 'border-warning/40 bg-warning-container/50 text-on-warning-container';
  const title =
    alert.kind === 'token_reuse'
      ? 'Refresh-token reuse'
      : alert.kind === 'not_me'
        ? '"This wasn\'t me" report'
        : 'Assisted recovery pending';
  return (
    <article className={`flex flex-col gap-2 rounded-control border p-3.5 ${style}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-label-md">
          {alert.kind === 'token_reuse' ? (
            <KeyRound aria-hidden="true" className="size-4" />
          ) : alert.kind === 'not_me' ? (
            <ShieldAlert aria-hidden="true" className="size-4" />
          ) : (
            <Hourglass aria-hidden="true" className="size-4" />
          )}
          {title}
        </span>
        <span className="font-mono text-mono-sm text-on-surface-variant">
          {formatRelative(alert.occurredAt)}
        </span>
      </div>
      <p className="text-body-sm text-on-surface">
        {alert.kind === 'token_reuse'
          ? 'Session family revoked for '
          : alert.kind === 'not_me'
            ? 'Unexpected sign-in request reported by '
            : 'Recovery requested for '}
        <span className="font-medium">{alert.email ?? 'an unknown user'}</span>
        {alert.ip ? ` from ${alert.ip}` : ''}.
      </p>
      <div className="flex items-center gap-3 pt-1">
        {alert.userId ? (
          <Link
            to={`/users/${alert.userId}`}
            className="text-label-md text-primary hover:underline"
          >
            Inspect user
          </Link>
        ) : null}
        {alert.kind === 'pending_recovery' ? (
          <Link to="/recovery" className="text-label-md text-primary hover:underline">
            Review queue
          </Link>
        ) : (
          <Link
            to={`/audit${alert.userId ? `?userId=${alert.userId}` : ''}`}
            className="text-label-md text-primary hover:underline"
          >
            View audit events
          </Link>
        )}
      </div>
    </article>
  );
}

function RecentEvents({ items }: { items: AuditItem[] }) {
  return (
    <DataTable
      caption="Recent security events"
      columns={[
        { key: 'event', label: 'Event' },
        { key: 'user', label: 'User' },
        { key: 'ip', label: 'Device / IP' },
        { key: 'result', label: 'Outcome' },
        { key: 'time', label: 'Timestamp' },
      ]}
    >
      {items.map((item) => (
        <tr key={item.id} className="hover:bg-surface-low/50">
          <Td>{eventLabel(item.eventType)}</Td>
          <Td>{item.actorEmail ?? item.targetEmail ?? '—'}</Td>
          <Td mono>{item.ip ?? '—'}</Td>
          <Td>
            <Badge tone={resultTone(item.result)}>{item.result}</Badge>
          </Td>
          <Td className="text-body-sm text-on-surface-variant tabular-nums">
            {formatDateTime(item.occurredAt)}
          </Td>
        </tr>
      ))}
    </DataTable>
  );
}

export function DashboardPage() {
  const { api } = useAuth();
  const loadStats = useCallback((signal: AbortSignal) => api.stats(signal), [api]);
  const loadEvents = useCallback((signal: AbortSignal) => api.audit({ limit: 8 }, signal), [api]);
  const stats = useAsync(loadStats, 'stats');
  const events = useAsync(loadEvents, 'events');
  const s = stats.data;
  const attested =
    s && s.devices.active > 0 ? Math.round((s.devices.attested / s.devices.active) * 1000) / 10 : 0;
  const noActivity =
    s && s.users.total <= 1 && s.series.every((p) => p.approvals === 0 && p.denials === 0);

  return (
    <>
      <PageHeader
        title="Security overview"
        description="Authentication activity across Correm OneAuth."
      />

      {stats.error ? (
        <ErrorState
          title="Unable to load the dashboard"
          message={errorMessage(stats.error)}
          onRetry={stats.reload}
        />
      ) : null}

      {!s && stats.loading ? (
        <div role="status" aria-label="Loading dashboard" className="flex flex-col gap-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
          <Skeleton className="h-72" />
        </div>
      ) : null}

      {s && noActivity ? (
        <EmptyState
          icon={<Activity />}
          title="No authentication events yet"
          message="Once users register their phones and answer sign-in requests, daily approvals and security alerts appear here."
          action={
            <Link
              to="/users"
              className="mt-2 rounded-control bg-primary px-4 py-2 text-label-lg text-on-primary"
            >
              Invite first user
            </Link>
          }
        />
      ) : null}

      {s ? (
        <>
          <section
            aria-label="Key metrics"
            className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-3"
          >
            <StatCard
              label="Total users"
              value={formatNumber(s.users.total)}
              icon={<Users className="size-[18px]" />}
              footer={<Badge tone="success">{formatNumber(s.users.active)} active</Badge>}
            />
            <StatCard
              label="Active devices"
              value={formatNumber(s.devices.active)}
              icon={<MonitorSmartphone className="size-[18px]" />}
              footer={<Badge>{attested}% attested</Badge>}
            />
            <StatCard
              label="Approvals today"
              value={formatNumber(s.today.approvals)}
              tone="success"
              icon={<CheckCircle2 className="size-[18px]" />}
            />
            <StatCard
              label="Denied today"
              value={formatNumber(s.today.denials)}
              tone="error"
              icon={<Ban className="size-[18px]" />}
            />
            <StatCard
              label="Failed logins today"
              value={formatNumber(s.today.failedLogins)}
              tone="warning"
              icon={<TriangleAlert className="size-[18px]" />}
            />
            <StatCard
              label="Pending recovery"
              value={formatNumber(s.pendingRecovery)}
              tone="warning"
              icon={<Hourglass className="size-[18px]" />}
              footer={
                <Link
                  to="/recovery"
                  className="rounded-control bg-secondary-container px-2.5 py-1 text-label-sm text-on-secondary-container hover:opacity-90"
                >
                  Review queue
                </Link>
              }
            />
          </section>

          <section className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
            <Card className="flex flex-col gap-4 p-6 lg:col-span-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-title-lg">Approvals vs denials (30 days)</h2>
                  <p className="text-body-sm text-on-surface-variant">
                    Daily push-approval outcomes across all phones
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge tone="success" dot>
                    Approvals
                  </Badge>
                  <Badge tone="error" dot>
                    Denials
                  </Badge>
                </div>
              </div>
              <ApprovalsChart series={s.series} />
            </Card>
            <Card className="flex flex-col gap-4 p-6 lg:col-span-4">
              <div className="flex items-center justify-between">
                <h2 className="text-title-lg">Critical security alerts</h2>
                <Badge tone={s.alerts.length > 0 ? 'error' : 'success'}>
                  {s.alerts.length > 0 ? `${s.alerts.length} active` : 'None'}
                </Badge>
              </div>
              {s.alerts.length === 0 ? (
                <p className="text-body-sm text-on-surface-variant">
                  No token reuse, "This wasn't me" reports or pending recovery in the last 7 days.
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {s.alerts.slice(0, 5).map((a) => (
                    <AlertCard key={`${a.kind}-${a.targetId ?? ''}-${a.occurredAt}`} alert={a} />
                  ))}
                </div>
              )}
            </Card>
          </section>
        </>
      ) : null}

      <section aria-labelledby="recent-events" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <h2 id="recent-events" className="text-title-lg">
            Recent security events
          </h2>
          <Link to="/audit" className="text-label-md text-primary hover:underline">
            View all audit logs
          </Link>
        </div>
        {events.error ? (
          <ErrorState
            title="Unable to load events"
            message={errorMessage(events.error)}
            onRetry={events.reload}
          />
        ) : events.data ? (
          events.data.items.length > 0 ? (
            <RecentEvents items={events.data.items} />
          ) : (
            <p className="text-body-sm text-on-surface-variant">No events yet.</p>
          )
        ) : (
          <Skeleton className="h-40" />
        )}
      </section>
    </>
  );
}
