import { Search, UserPlus, UserSearch } from 'lucide-react';
import { useCallback, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { UserRole, UserStatus } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../components/ui/Button';
import { Badge, EmptyState, ErrorState, LoadingBlock, PageHeader } from '../components/ui/Display';
import { SelectField, TextField } from '../components/ui/Field';
import { Modal } from '../components/ui/Modal';
import { DataTable, LoadMore, Td } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';
import { usePagedList } from '../hooks/useAsync';
import { useDebounced } from '../hooks/useDebounced';
import { errorCode, errorMessage, fieldErrors } from '../lib/errors';
import { formatDateTime } from '../lib/format';
import { roleLabel, userStatusLabel, userStatusTone } from './users-labels';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function InviteDialog({
  open,
  onClose,
  onInvited,
}: {
  open: boolean;
  onClose: () => void;
  onInvited: () => void;
}) {
  const { api } = useAuth();
  const toast = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('user');
  const [errors, setErrors] = useState<{ email?: string; name?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName('');
    setEmail('');
    setRole('user');
    setErrors({});
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    const next: typeof errors = {};
    if (!EMAIL.test(email.trim())) next.email = 'Enter a valid work email.';
    if (name.trim().length > 100) next.name = 'Use at most 100 characters.';
    setErrors(next);
    if (next.email || next.name) return;
    setBusy(true);
    try {
      await api.invite({
        email: email.trim(),
        role,
        ...(name.trim() ? { name: name.trim() } : {}),
      });
      toast.show(`Invite sent to ${email.trim()}.`);
      reset();
      onInvited();
      onClose();
    } catch (error) {
      const fields = fieldErrors(error);
      setErrors({
        ...(fields.email ? { email: fields.email } : {}),
        form:
          errorCode(error) === 'USER_EXISTS'
            ? 'A user with this email already exists.'
            : errorMessage(error),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Invite user"
      description="Send a time-limited invite link. The person sets a password, then registers the OneAuth app."
      onClose={() => {
        reset();
        onClose();
      }}
      closable={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => submit()} loading={busy}>
            Send invite
          </Button>
        </>
      }
    >
      <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        {errors.form ? (
          <p
            role="alert"
            className="rounded-control bg-error-container p-3 text-body-sm text-on-error-container"
          >
            {errors.form}
          </p>
        ) : null}
        <TextField
          label="Full name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          placeholder="e.g. Jordan Patel"
        />
        <TextField
          label="Work email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email}
          placeholder="jordan.patel@correm.com"
          data-autofocus
        />
        <SelectField
          label="Role"
          value={role}
          onChange={(e) => setRole(e.target.value as UserRole)}
          options={[
            { value: 'user', label: 'User' },
            { value: 'superadmin', label: 'Superadmin' },
          ]}
        />
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

export function UsersPage() {
  const { api } = useAuth();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<UserStatus | ''>('');
  const [role, setRole] = useState<UserRole | ''>('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const search = useDebounced(q.trim(), 300);

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      api.users({ q: search || undefined, status, role, cursor, limit: 20 }, signal),
    [api, search, status, role],
  );
  const list = usePagedList(fetchPage, `${search}|${status}|${role}`);
  const filtered = search !== '' || status !== '' || role !== '';

  const resend = async (email: string, inviteRole: UserRole) => {
    try {
      await api.invite({ email, role: inviteRole });
      toast.show(`Invite re-sent to ${email}.`);
    } catch (error) {
      toast.show(errorMessage(error), 'error');
    }
  };

  return (
    <>
      <PageHeader
        title="Users"
        description="Directory accounts, invite status and roles."
        actions={
          <Button
            icon={<UserPlus aria-hidden="true" className="size-4" />}
            onClick={() => setInviteOpen(true)}
          >
            Invite user
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative min-w-64 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2.5 left-3 size-4 text-on-surface-variant"
          />
          <TextField
            label="Search users"
            labelHidden
            type="search"
            placeholder="Filter by email…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="w-44">
          <SelectField
            label="Status"
            labelHidden
            value={status}
            onChange={(e) => setStatus(e.target.value as UserStatus | '')}
            options={[
              { value: '', label: 'All statuses' },
              { value: 'active', label: 'Active' },
              { value: 'invited', label: 'Invited' },
              { value: 'locked', label: 'Locked' },
              { value: 'disabled', label: 'Disabled' },
            ]}
          />
        </div>
        <div className="w-44">
          <SelectField
            label="Role"
            labelHidden
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole | '')}
            options={[
              { value: '', label: 'All roles' },
              { value: 'user', label: 'User' },
              { value: 'superadmin', label: 'Superadmin' },
            ]}
          />
        </div>
      </div>

      {list.error ? (
        <ErrorState
          title="Failed to load users"
          message={errorMessage(list.error)}
          onRetry={list.reload}
        />
      ) : null}
      {list.loading && !list.loaded ? <LoadingBlock label="Loading users" /> : null}
      {list.loaded && list.items.length === 0 && !list.error ? (
        <EmptyState
          icon={<UserSearch />}
          title={filtered ? 'No matching users' : 'No users yet'}
          message={
            filtered
              ? 'Clear the search or filters to see all accounts.'
              : 'Invite the first person to Correm OneAuth.'
          }
          action={
            filtered ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setQ('');
                  setStatus('');
                  setRole('');
                }}
              >
                Reset filters
              </Button>
            ) : (
              <Button onClick={() => setInviteOpen(true)}>Invite user</Button>
            )
          }
        />
      ) : null}
      {list.items.length > 0 ? (
        <>
          <DataTable
            caption="Users"
            columns={[
              { key: 'user', label: 'User' },
              { key: 'role', label: 'Role' },
              { key: 'status', label: 'Status' },
              { key: 'devices', label: 'Devices' },
              { key: 'last', label: 'Last sign-in' },
              { key: 'actions', label: <span className="sr-only">Actions</span> },
            ]}
          >
            {list.items.map((u) => (
              <tr key={u.id} className="hover:bg-surface-low/50">
                <Td>
                  <Link
                    to={`/users/${u.id}`}
                    className="text-label-lg text-on-surface hover:text-primary hover:underline"
                  >
                    {u.name ?? u.email}
                  </Link>
                  {u.name ? (
                    <p className="text-body-sm text-on-surface-variant">{u.email}</p>
                  ) : null}
                </Td>
                <Td>{roleLabel(u.role)}</Td>
                <Td>
                  <Badge tone={userStatusTone(u.status)}>
                    {userStatusLabel(u.status, u.lockedUntil)}
                  </Badge>
                </Td>
                <Td className="tabular-nums">{u.activeDevices}</Td>
                <Td className="text-body-sm text-on-surface-variant tabular-nums">
                  {u.status === 'invited' ? 'Pending enrollment' : formatDateTime(u.lastLoginAt)}
                </Td>
                <Td className="text-right">
                  {u.status === 'invited' ? (
                    <Button variant="link" size="sm" onClick={() => resend(u.email, u.role)}>
                      Resend invite
                    </Button>
                  ) : (
                    <Link
                      to={`/users/${u.id}`}
                      className="text-label-md text-primary hover:underline"
                      aria-label={`Inspect ${u.email}`}
                    >
                      Inspect
                    </Link>
                  )}
                </Td>
              </tr>
            ))}
          </DataTable>
          <LoadMore hasMore={list.hasMore} onLoadMore={list.loadMore} loading={list.loadingMore} />
        </>
      ) : null}
      <InviteDialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        onInvited={list.reload}
      />
    </>
  );
}
