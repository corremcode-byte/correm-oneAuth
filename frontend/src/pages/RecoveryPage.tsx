import { CheckCircle2, Clock, ListChecks } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { RecoveryRequest } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { ReauthCancelled } from '../auth/reauth-errors';
import { useReauth } from '../auth/ReauthProvider';
import { Button } from '../components/ui/Button';
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
} from '../components/ui/Display';
import { SelectField, TextareaField } from '../components/ui/Field';
import { ConfirmDialog } from '../components/ui/Modal';
import { LoadMore } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';
import { usePagedList } from '../hooks/useAsync';
import { errorCode, errorMessage } from '../lib/errors';
import { formatDateTime, formatDuration } from '../lib/format';
import { recoveryStatusTone } from './recovery-labels';

const NOTES_MAX = 500;

function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function RequestCard({
  request,
  now,
  onDecide,
}: {
  request: RecoveryRequest;
  now: number;
  onDecide: (r: RecoveryRequest, decision: 'approve' | 'reject') => void;
}) {
  const delayLeft = Date.parse(request.delayUntil) - now;
  const open = request.status === 'pending' || request.status === 'approved';
  return (
    <Card
      as="article"
      className="flex flex-col gap-4 p-5"
      aria-label={`Recovery request of ${request.user.email}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            to={`/users/${request.user.id}`}
            className="text-title-md text-on-surface hover:text-primary hover:underline"
          >
            {request.user.email}
          </Link>
          <p className="text-body-sm text-on-surface-variant">
            Requested {formatDateTime(request.requestedAt)}
            {request.ip ? <span className="font-mono"> · {request.ip}</span> : null}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={recoveryStatusTone(request.status)}>{request.status}</Badge>
          {request.status === 'pending' ? (
            delayLeft > 0 ? (
              <Badge tone="warning">
                <Clock aria-hidden="true" className="size-3.5" />
                Delay: {formatDuration(delayLeft)} left
              </Badge>
            ) : (
              <Badge tone="success">
                <CheckCircle2 aria-hidden="true" className="size-3.5" />
                Delay complete
              </Badge>
            )
          ) : null}
        </div>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-control bg-surface-low p-3 dark:bg-surface-container">
          <dt className="text-label-md text-on-surface-variant">Reason given by the user</dt>
          <dd className="text-body-md text-on-surface">{request.reason ?? 'No reason given.'}</dd>
        </div>
        <div className="rounded-control bg-surface-low p-3 dark:bg-surface-container">
          <dt className="text-label-md text-on-surface-variant">Identity-check notes</dt>
          <dd className="text-body-md text-on-surface">
            {request.notes ?? 'None yet (added when you decide).'}
          </dd>
        </div>
      </dl>
      <p className="text-body-sm text-on-surface-variant">
        Expires {formatDateTime(request.expiresAt)}
        {request.ticketExpiresAt
          ? ` · ticket valid until ${formatDateTime(request.ticketExpiresAt)}`
          : ''}
      </p>
      {open ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => onDecide(request, 'reject')}>
            Reject
          </Button>
          {request.status === 'pending' ? (
            <Button
              onClick={() => onDecide(request, 'approve')}
              disabled={!request.canApprove}
              title={request.canApprove ? undefined : 'Approval is possible after the safety delay'}
            >
              Approve recovery
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

export function RecoveryPage() {
  const { api } = useAuth();
  const toast = useToast();
  const { runSensitive } = useReauth();
  const now = useMinuteClock();
  const [status, setStatus] = useState('pending');
  const [decision, setDecision] = useState<{
    request: RecoveryRequest;
    kind: 'approve' | 'reject';
  } | null>(null);
  const [notes, setNotes] = useState('');
  const [notesError, setNotesError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      api.recoveryRequests({ status: status || undefined, cursor, limit: 20 }, signal),
    [api, status],
  );
  const list = usePagedList(fetchPage, status);

  const decide = async () => {
    if (!decision || busy) return;
    const text = notes.replace(/\s+/g, ' ').trim();
    if (text.length > NOTES_MAX) {
      setNotesError(`Use at most ${NOTES_MAX} characters.`);
      return;
    }
    setBusy(true);
    try {
      const { request, kind } = decision;
      if (kind === 'approve') {
        await runSensitive('Approving a recovery', () =>
          api.approveRecovery(request.id, text || undefined),
        );
        toast.show(`Recovery approved. ${request.user.email} receives a one-time ticket by email.`);
      } else {
        await runSensitive('Rejecting a recovery', () =>
          api.rejectRecovery(request.id, text || undefined),
        );
        toast.show(`Recovery request of ${request.user.email} rejected.`);
      }
      setDecision(null);
      setNotes('');
      list.reload();
    } catch (error) {
      if (error instanceof ReauthCancelled) return;
      const code = errorCode(error);
      toast.show(
        code === 'RECOVERY_DELAY_NOT_ELAPSED'
          ? 'The safety delay has not passed yet.'
          : code === 'INVALID_STATE_TRANSITION'
            ? 'This request was already decided or has expired.'
            : errorMessage(error),
        'error',
      );
      list.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Assisted recovery queue"
        description="Check the person's identity out of band before approving. Approval is possible only after the safety delay."
        actions={
          <div className="w-44">
            <SelectField
              label="Status"
              labelHidden
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              options={[
                { value: 'pending', label: 'Pending' },
                { value: 'approved', label: 'Approved' },
                { value: 'completed', label: 'Completed' },
                { value: 'rejected', label: 'Rejected' },
                { value: 'expired', label: 'Expired' },
                { value: 'cancelled', label: 'Cancelled' },
                { value: '', label: 'All' },
              ]}
            />
          </div>
        }
      />
      {list.error ? (
        <ErrorState
          title="Unable to load the recovery queue"
          message={errorMessage(list.error)}
          onRetry={list.reload}
        />
      ) : null}
      {list.loading && !list.loaded ? (
        <LoadingBlock label="Loading recovery requests" rows={3} />
      ) : null}
      {list.loaded && list.items.length === 0 && !list.error ? (
        <EmptyState
          icon={<ListChecks />}
          title={status === 'pending' ? 'Recovery queue is clear' : 'No requests'}
          message={
            status === 'pending'
              ? 'No assisted-recovery requests need review.'
              : 'No requests with this status.'
          }
        />
      ) : null}
      <div className="flex flex-col gap-4">
        {list.items.map((r) => (
          <RequestCard
            key={r.id}
            request={r}
            now={now}
            onDecide={(request, kind) => setDecision({ request, kind })}
          />
        ))}
      </div>
      <LoadMore hasMore={list.hasMore} onLoadMore={list.loadMore} loading={list.loadingMore} />

      <ConfirmDialog
        open={decision !== null}
        title={decision?.kind === 'approve' ? 'Approve recovery?' : 'Reject recovery?'}
        message={
          decision?.kind === 'approve'
            ? `${decision.request.user.email} receives a one-time recovery ticket by email. All their old phones are revoked when they use it. Only approve after verifying their identity.`
            : `The request of ${decision?.request.user.email ?? ''} ends and the user is emailed.`
        }
        confirmLabel={decision?.kind === 'approve' ? 'Approve recovery' : 'Reject request'}
        tone={decision?.kind === 'approve' ? 'primary' : 'danger'}
        busy={busy}
        onCancel={() => {
          setDecision(null);
          setNotes('');
          setNotesError(null);
        }}
        onConfirm={decide}
      >
        <TextareaField
          label="Identity-check notes (optional)"
          hint="How you verified the person. Stored with the decision; never put passwords or codes here."
          value={notes}
          maxLength={NOTES_MAX + 50}
          onChange={(e) => {
            setNotes(e.target.value);
            setNotesError(null);
          }}
          error={notesError}
        />
      </ConfirmDialog>
    </>
  );
}
