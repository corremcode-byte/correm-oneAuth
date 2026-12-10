import { act, screen, waitFor, within } from '@testing-library/react';
import { ApiError } from '../lib/api-client';
import {
  ADMIN_ID,
  device,
  httpError,
  sessionInfo,
  signedInApi,
  stats,
  user,
} from '../test/fake-api';
import { currentPath, renderApp } from '../test/render';

const FRESH = new Date(Date.now() + 4 * 60_000).toISOString();

describe('DashboardPage', () => {
  it('loading skeleton, then stat cards, chart and alerts', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = signedInApi().on('GET /admin/stats', async () => {
      await gate;
      return { data: stats() };
    });
    renderApp(api, '/');
    expect(await screen.findByRole('status', { name: 'Loading dashboard' })).toBeInTheDocument();
    await act(async () => {
      release();
      await gate;
    });
    const metrics = await screen.findByRole('region', { name: 'Key metrics' });
    expect(within(metrics).getByRole('article', { name: 'Approvals today' })).toHaveTextContent(
      '4,812',
    );
    expect(within(metrics).getByRole('article', { name: 'Active devices' })).toHaveTextContent(
      '80% attested',
    );
    expect(
      screen.getByRole('img', { name: /Approvals and denials per day for the last 30 days/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('Refresh-token reuse')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Recovery.*4 pending/ })).toHaveAttribute(
      'href',
      '/recovery',
    );
  });

  it('Phase 7: risk alerts show the rule, summary, account and links', async () => {
    const api = signedInApi().on('GET /admin/stats', () => ({
      data: stats({
        alerts: [
          {
            kind: 'risk',
            occurredAt: new Date().toISOString(),
            userId: 'u-risk',
            email: 'erin@correm.com',
            ip: '203.0.113.9',
            targetId: 'u-risk',
            rule: 'impossible_travel',
            summary: 'Activity from two different networks within 60 min',
          },
          {
            kind: 'risk',
            occurredAt: new Date().toISOString(),
            userId: null,
            email: null,
            ip: '198.51.100.1',
            targetId: null,
            rule: 'something_new',
            summary: '',
          },
        ],
      }),
    }));
    renderApp(api, '/');
    expect(await screen.findByText('Unusual network change')).toBeInTheDocument();
    expect(screen.getByText(/Activity from two different networks within 60 min/)).toBeInTheDocument();
    expect(screen.getByText('erin@correm.com')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inspect user' })).toHaveAttribute(
      'href',
      '/users/u-risk',
    );
    // Unknown rule names still render (forward compatible).
    expect(screen.getByText('Risk rule triggered')).toBeInTheDocument();
    expect(screen.getByText('Source IP 198.51.100.1.')).toBeInTheDocument();
  });

  it('error -> banner with retry that reloads', async () => {
    let calls = 0;
    const api = signedInApi().on('GET /admin/stats', () => {
      calls += 1;
      return calls === 1
        ? httpError(503, 'SERVICE_UNAVAILABLE', 'Service unavailable.')
        : { data: stats() };
    });
    const { user: u } = renderApp(api, '/');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Unable to load the dashboard');
    await u.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('region', { name: 'Key metrics' })).toBeInTheDocument();
  });

  it('empty platform -> "No authentication events yet" with an invite link', async () => {
    const api = signedInApi().on(
      'GET /admin/stats',
      stats({
        users: { total: 1, active: 1, invited: 0, locked: 0, disabled: 0 },
        series: Array.from({ length: 30 }, (_, i) => ({
          day: `2026-11-${10 + i}`,
          approvals: 0,
          denials: 0,
        })),
        alerts: [],
        pendingRecovery: 0,
      }),
    );
    renderApp(api, '/');
    expect(await screen.findByText('No authentication events yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Invite first user' })).toHaveAttribute(
      'href',
      '/users',
    );
  });

  it('expired session on any call -> back to sign-in with an explanation', async () => {
    const api = signedInApi().on(
      'GET /admin/stats',
      httpError(401, 'ADMIN_SESSION_EXPIRED', 'Your admin session has ended.'),
    );
    renderApp(api, '/');
    expect(await screen.findByText(/Your admin session ended/)).toBeInTheDocument();
    expect(currentPath()).toMatch(/^\/login\?reason=expired/);
  });
});

describe('UsersPage', () => {
  it('lists users with status badges and pagination', async () => {
    const api = signedInApi().on('GET /admin/users', (call) =>
      call.path.includes('cursor=')
        ? {
            data: {
              items: [user({ id: 'u3', email: 'liam@correm.com', name: null, status: 'disabled' })],
              nextCursor: null,
            },
          }
        : {
            data: {
              items: [
                user(),
                user({
                  id: 'u2',
                  email: 'sofia@correm.com',
                  name: 'Sofia',
                  status: 'invited',
                  activeDevices: 0,
                }),
              ],
              nextCursor: 'u2',
            },
          },
    );
    const { user: u } = renderApp(api, '/users');
    const table = await screen.findByRole('table', { name: 'Users' });
    expect(within(table).getByText('Marcus Vance')).toBeInTheDocument();
    expect(within(table).getByText('Pending enrollment')).toBeInTheDocument();
    expect(within(table).getByText('Invited')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await within(table).findByText('liam@correm.com')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('filters + search go to the API; no match -> empty state with reset', async () => {
    const api = signedInApi().on('GET /admin/users', { items: [], nextCursor: null });
    const { user: u } = renderApp(api, '/users');
    await u.selectOptions(await screen.findByLabelText('Status'), 'locked');
    await u.type(screen.getByLabelText('Search users'), 'vance');
    await waitFor(() => expect(api.calls.at(-1)?.path).toContain('q=vance'));
    expect(api.calls.at(-1)?.path).toContain('status=locked');
    expect(await screen.findByText('No matching users')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.getByLabelText('Status')).toHaveValue('');
  });

  it('403 from the server -> permission message', async () => {
    const api = signedInApi().on('GET /admin/users', httpError(403, 'FORBIDDEN'));
    renderApp(api, '/users');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission for this action.',
    );
  });

  it('invite: validation, CSRF header, success toast, duplicate -> message, double click -> one request', async () => {
    let inviteCalls = 0;
    const api = signedInApi()
      .on('GET /admin/users', { items: [], nextCursor: null })
      .on('POST /admin/users/invite', async (call) => {
        inviteCalls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return (call.body as { email: string }).email === 'dup@correm.com'
          ? httpError(409, 'USER_EXISTS')
          : { status: 201, data: { user: user(), inviteExpiresAt: '2026-12-12T00:00:00Z' } };
      });
    const { user: u } = renderApp(api, '/users');
    await u.click(await screen.findByRole('button', { name: 'Invite user' }));
    const dialog = screen.getByRole('dialog', { name: 'Invite user' });
    await u.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    expect(within(dialog).getByText('Enter a valid work email.')).toBeInTheDocument();
    await u.type(within(dialog).getByLabelText('Work email'), 'dup@correm.com');
    await u.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    expect(
      await within(dialog).findByText('A user with this email already exists.'),
    ).toBeInTheDocument();
    await u.clear(within(dialog).getByLabelText('Work email'));
    await u.type(within(dialog).getByLabelText('Work email'), 'new@correm.com');
    await u.selectOptions(within(dialog).getByLabelText('Role'), 'superadmin');
    const send = within(dialog).getByRole('button', { name: 'Send invite' });
    await u.dblClick(send);
    expect(await screen.findByText('Invite sent to new@correm.com.')).toBeInTheDocument();
    expect(inviteCalls).toBe(2);
    const last = api.callsTo('POST /admin/users/invite').at(-1);
    expect(last?.body).toEqual({ email: 'new@correm.com', role: 'superadmin' });
    expect(last?.headers['X-CSRF-Token']).toBe('csrf-token-1');
  });

  it('network failure while loading -> error with retry', async () => {
    let n = 0;
    const api = signedInApi().on('GET /admin/users', () => {
      n += 1;
      return n === 1
        ? new ApiError('network', 'x')
        : { data: { items: [user()], nextCursor: null } };
    });
    const { user: u } = renderApp(api, '/users');
    await u.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Marcus Vance')).toBeInTheDocument();
  });
});

describe('UserDetailPage', () => {
  const U = user({ id: '0193f0a0-0000-7000-8000-000000000001' });
  const detail = { user: U, appSessions: [], adminSessions: [], recoveryCodesLeft: 7 };

  function detailApi(reauthUntil: string | null = FRESH) {
    return signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil }))
      .on(`GET /admin/users/${U.id}`, detail)
      .on(`GET /admin/users/${U.id}/devices`, { devices: [device()] })
      .on('GET /admin/recovery-requests', { items: [], nextCursor: null });
  }

  it('header, tabs (keyboard), devices, empty recovery history', async () => {
    const { user: u } = renderApp(detailApi(), `/users/${U.id}`);
    expect(await screen.findByRole('heading', { name: /Marcus Vance/ })).toBeInTheDocument();
    expect(screen.getByText(/7 recovery codes left/)).toBeInTheDocument();
    expect(await screen.findByText('StrongBox')).toBeInTheDocument();
    screen.getByRole('tab', { name: /Devices/ }).focus();
    await u.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Recovery' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('No recovery history')).toBeInTheDocument();
  });

  it('unknown user -> not found', async () => {
    const api = signedInApi().on(
      `GET /admin/users/${U.id}`,
      httpError(404, 'NOT_FOUND', 'User not found.'),
    );
    renderApp(api, `/users/${U.id}`);
    expect(await screen.findByText('User not found')).toBeInTheDocument();
  });

  it('disable: confirm dialog -> PATCH (recent re-approval) -> toast; cancel sends nothing', async () => {
    const api = detailApi().on(
      `PATCH /admin/users/${U.id}/status`,
      user({ ...U, status: 'disabled' }),
    );
    const { user: u } = renderApp(api, `/users/${U.id}`);
    await u.click(await screen.findByRole('button', { name: 'Disable user' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Disable user?' });
    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.callsTo(`PATCH /admin/users/${U.id}/status`)).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: 'Disable user' }));
    await u.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disable user' }),
    );
    expect(await screen.findByText(`${U.email} is disabled.`)).toBeInTheDocument();
    expect(api.callsTo(`PATCH /admin/users/${U.id}/status`)[0]?.body).toEqual({
      action: 'disable',
    });
  });

  it('force sign-out without a recent re-approval: phone confirmation dialog (number) -> approved -> request sent', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = detailApi(null)
      .on('POST /admin/auth/reauth', {
        challengeId: 'c-1',
        number: '62',
        expiresIn: 120,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      })
      .on('GET /admin/auth/reauth/c-1', { status: 'approved', reauthUntil: FRESH })
      .on(`POST /admin/users/${U.id}/force-signout`, {
        revokedAppSessions: 2,
        revokedAdminSessions: 1,
      });
    const { user: u } = renderApp(api, `/users/${U.id}`, { fakeTimers: true });
    await u.click(await screen.findByRole('button', { name: 'Force sign-out' }));
    await u.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Force sign-out' }),
    );
    const confirm = await screen.findByRole('dialog', { name: 'Confirm on your phone' });
    expect(await within(confirm).findByLabelText('Number 62')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(
      await screen.findByText('Signed out of 2 phone and 1 console sessions.'),
    ).toBeInTheDocument();
    expect(api.callsTo(`POST /admin/users/${U.id}/force-signout`)).toHaveLength(1);
    vi.useRealTimers();
  });

  it('re-approval denied / cancelled -> the action is NOT sent', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = detailApi(null)
      .on('POST /admin/auth/reauth', {
        challengeId: 'c-2',
        number: '13',
        expiresIn: 120,
        expiresAt: FRESH,
      })
      .on('GET /admin/auth/reauth/c-2', { status: 'denied' })
      .on(`POST /admin/users/${U.id}/force-signout`, {
        revokedAppSessions: 0,
        revokedAdminSessions: 0,
      });
    const { user: u } = renderApp(api, `/users/${U.id}`, { fakeTimers: true });
    await u.click(await screen.findByRole('button', { name: 'Force sign-out' }));
    await u.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Force sign-out' }),
    );
    await screen.findByRole('dialog', { name: 'Confirm on your phone' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText('The request was denied on your phone.')).toBeInTheDocument();
    await u.click(
      within(screen.getByRole('dialog', { name: 'Confirm on your phone' })).getByRole('button', {
        name: 'Cancel',
      }),
    );
    expect(api.callsTo(`POST /admin/users/${U.id}/force-signout`)).toHaveLength(0);
    vi.useRealTimers();
  });

  it('own account: disable is not offered (cannot modify self)', async () => {
    const self = user({ id: ADMIN_ID, email: 'root@correm.com', role: 'superadmin' });
    const api = signedInApi()
      .on(`GET /admin/users/${ADMIN_ID}`, { ...detail, user: self })
      .on(`GET /admin/users/${ADMIN_ID}/devices`, { devices: [] });
    renderApp(api, `/users/${ADMIN_ID}`);
    expect(await screen.findByRole('button', { name: 'Disable user' })).toBeDisabled();
  });

  it('revoke a device: confirm -> POST revoke', async () => {
    const api = detailApi().on(
      `POST /admin/devices/${device().id}/revoke`,
      device({ status: 'revoked' }),
    );
    const { user: u } = renderApp(api, `/users/${U.id}`);
    await u.click(await screen.findByRole('button', { name: 'Revoke' }));
    await u.click(
      within(screen.getByRole('alertdialog', { name: 'Revoke device?' })).getByRole('button', {
        name: 'Revoke device',
      }),
    );
    expect(await screen.findByText(/Device revoked/)).toBeInTheDocument();
  });
});
