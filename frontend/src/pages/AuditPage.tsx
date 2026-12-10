import { ChevronDown, ChevronRight, Download, ScrollText } from 'lucide-react';
import { Fragment, useCallback, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../components/ui/Button';
import { Badge, EmptyState, ErrorState, LoadingBlock, PageHeader } from '../components/ui/Display';
import { SelectField, TextField } from '../components/ui/Field';
import { DataTable, LoadMore, Td } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';
import { useAsync, usePagedList } from '../hooks/useAsync';
import { errorMessage } from '../lib/errors';
import { formatDateTime } from '../lib/format';
import { resultTone } from './audit-labels';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;
const RANGES: Record<string, number | null> = {
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  all: null,
};

interface Filters {
  eventType: string;
  result: string;
  range: string;
  userId: string;
  deviceId: string;
  ip: string;
}

function isIp(value: string): boolean {
  return IPV4.test(value) || (value.includes(':') && IPV6.test(value));
}

export function AuditPage() {
  const { api } = useAuth();
  const toast = useToast();
  const [params] = useSearchParams();
  const [filters, setFilters] = useState<Filters>({
    eventType: '',
    result: '',
    range: '7d',
    userId: params.get('userId') ?? '',
    deviceId: '',
    ip: '',
  });
  // Text inputs are applied on submit; selects apply at once.
  const [userInput, setUserInput] = useState(params.get('userId') ?? '');
  const [deviceInput, setDeviceInput] = useState('');
  const [ipInput, setIpInput] = useState('');
  const [errors, setErrors] = useState<{ user?: string; device?: string; ip?: string }>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // Fixed per filter change so the "from" time does not move on every render.
  const [rangeAnchor, setRangeAnchor] = useState(() => Date.now());

  const loadTypes = useCallback((signal: AbortSignal) => api.eventTypes(signal), [api]);
  const types = useAsync(loadTypes, 'event-types');

  const query = useMemo(() => {
    const span = RANGES[filters.range] ?? null;
    return {
      eventType: filters.eventType || undefined,
      result: filters.result || undefined,
      userId: filters.userId || undefined,
      deviceId: filters.deviceId || undefined,
      ip: filters.ip || undefined,
      from: span ? new Date(rangeAnchor - span).toISOString() : undefined,
    };
  }, [filters, rangeAnchor]);

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      api.audit({ ...query, cursor, limit: 25 }, signal),
    [api, query],
  );
  const list = usePagedList(fetchPage, JSON.stringify(query));

  const setFilter = (patch: Partial<Filters>) => {
    setRangeAnchor(Date.now());
    setFilters((f) => ({ ...f, ...patch }));
  };

  const applyText = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    let userId = '';
    const user = userInput.trim();
    if (user) {
      if (UUID.test(user)) userId = user;
      else if (user.includes('@')) {
        try {
          const found = await api.users({ q: user.toLowerCase(), limit: 10 });
          const match = found.items.find((u) => u.email === user.toLowerCase());
          if (match) userId = match.id;
          else next.user = 'No user with this email.';
        } catch (error) {
          next.user = errorMessage(error);
        }
      } else next.user = 'Enter an email or a user ID.';
    }
    const device = deviceInput.trim();
    if (device && !UUID.test(device)) next.device = 'Enter a device ID (UUID).';
    const ip = ipInput.trim();
    if (ip && !isIp(ip)) next.ip = 'Enter an IPv4 or IPv6 address.';
    setErrors(next);
    if (next.user || next.device || next.ip) return;
    setFilter({ userId, deviceId: device, ip });
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await api.exportAudit(query);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.show('Audit CSV downloaded.');
    } catch (error) {
      toast.show(errorMessage(error), 'error');
    } finally {
      setExporting(false);
    }
  };

  const typeOptions = [
    { value: '', label: 'All event types' },
    ...(types.data?.eventTypes ?? []).map((t) => ({ value: t, label: t })),
  ];

  return (
    <>
      <PageHeader
        title="Audit logs"
        description="Append-only security event trail with structured metadata (no secrets)."
        actions={
          <Button
            variant="secondary"
            icon={<Download aria-hidden="true" className="size-4" />}
            loading={exporting}
            onClick={exportCsv}
          >
            Export CSV
          </Button>
        }
      />

      <form
        noValidate
        onSubmit={(e) => void applyText(e)}
        aria-label="Audit filters"
        className="grid gap-3 md:grid-cols-3 xl:grid-cols-6"
      >
        <SelectField
          label="Event type"
          value={filters.eventType}
          onChange={(e) => setFilter({ eventType: e.target.value })}
          options={typeOptions}
        />
        <SelectField
          label="Result"
          value={filters.result}
          onChange={(e) => setFilter({ result: e.target.value })}
          options={[
            { value: '', label: 'All results' },
            { value: 'success', label: 'Success' },
            { value: 'failure', label: 'Failure' },
            { value: 'denied', label: 'Denied' },
          ]}
        />
        <SelectField
          label="Date range"
          value={filters.range}
          onChange={(e) => setFilter({ range: e.target.value })}
          options={[
            { value: '24h', label: 'Last 24 hours' },
            { value: '7d', label: 'Last 7 days' },
            { value: '30d', label: 'Last 30 days' },
            { value: 'all', label: 'All time' },
          ]}
        />
        <TextField
          label="User (email or ID)"
          value={userInput}
          onChange={(e) => setUserInput(e.target.value)}
          error={errors.user}
          placeholder="user@correm.com"
        />
        <TextField
          label="Device ID"
          value={deviceInput}
          onChange={(e) => setDeviceInput(e.target.value)}
          error={errors.device}
          className="font-mono"
        />
        <TextField
          label="IP address"
          value={ipInput}
          onChange={(e) => setIpInput(e.target.value)}
          error={errors.ip}
          className="font-mono"
          placeholder="203.0.113.7"
        />
        <div className="flex gap-2 md:col-span-3 xl:col-span-6">
          <Button type="submit" variant="secondary">
            Apply filters
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setUserInput('');
              setDeviceInput('');
              setIpInput('');
              setErrors({});
              setFilter({
                eventType: '',
                result: '',
                range: '7d',
                userId: '',
                deviceId: '',
                ip: '',
              });
            }}
          >
            Clear
          </Button>
        </div>
      </form>

      {list.error ? (
        <ErrorState
          title="Audit query failed"
          message={errorMessage(list.error)}
          onRetry={list.reload}
        />
      ) : null}
      {list.loading && !list.loaded ? <LoadingBlock label="Loading audit events" /> : null}
      {list.loaded && list.items.length === 0 && !list.error ? (
        <EmptyState
          icon={<ScrollText />}
          title="No audit events match"
          message="Try a longer date range or clear some filters."
        />
      ) : null}
      {list.items.length > 0 ? (
        <>
          <DataTable
            caption="Audit events"
            columns={[
              { key: 'x', label: <span className="sr-only">Details</span>, className: 'w-10' },
              { key: 'type', label: 'Event type' },
              { key: 'actor', label: 'Actor' },
              { key: 'ip', label: 'IP address' },
              { key: 'result', label: 'Result' },
              { key: 'time', label: 'Timestamp' },
            ]}
          >
            {list.items.map((e) => {
              const open = expanded === e.id;
              return (
                <Fragment key={e.id}>
                  <tr className="hover:bg-surface-low/50">
                    <Td>
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={
                          open ? `Hide details of ${e.eventType}` : `Show details of ${e.eventType}`
                        }
                        onClick={() => setExpanded(open ? null : e.id)}
                        className="rounded p-1 text-on-surface-variant hover:bg-surface-low"
                      >
                        {open ? (
                          <ChevronDown aria-hidden="true" className="size-4" />
                        ) : (
                          <ChevronRight aria-hidden="true" className="size-4" />
                        )}
                      </button>
                    </Td>
                    <Td mono>{e.eventType}</Td>
                    <Td>{e.actorEmail ?? e.actorType}</Td>
                    <Td mono>{e.ip ?? '—'}</Td>
                    <Td>
                      <Badge tone={resultTone(e.result)}>{e.result}</Badge>
                    </Td>
                    <Td className="text-body-sm text-on-surface-variant tabular-nums">
                      {formatDateTime(e.occurredAt, true)}
                    </Td>
                  </tr>
                  {open ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="bg-surface-low px-6 py-4 dark:bg-surface-container"
                      >
                        <pre className="overflow-x-auto font-mono text-mono-sm whitespace-pre-wrap text-on-surface">
                          {JSON.stringify(
                            {
                              id: e.id,
                              eventType: e.eventType,
                              actor: { type: e.actorType, id: e.actorId, email: e.actorEmail },
                              target: { type: e.targetType, id: e.targetId, email: e.targetEmail },
                              deviceId: e.deviceId,
                              requestId: e.requestId,
                              metadata: e.metadata,
                            },
                            null,
                            2,
                          )}
                        </pre>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </DataTable>
          <LoadMore hasMore={list.hasMore} onLoadMore={list.loadMore} loading={list.loadingMore} />
        </>
      ) : null}
    </>
  );
}
