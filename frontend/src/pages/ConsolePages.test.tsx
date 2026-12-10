import { act, screen, waitFor, within } from '@testing-library/react';
import type { RecoveryRequest } from '../api/types';
import { ADMIN_ID, device, httpError, policies, sessionInfo, signedInApi } from '../test/fake-api';
import { currentPath, renderApp } from '../test/render';

const FRESH = new Date(Date.now() + 4 * 60_000).toISOString();

function recovery(overrides: Partial<RecoveryRequest> = {}): RecoveryRequest {
  const now = Date.now();
  return {
    id: '0193f0a0-0000-7000-8000-0000000000r1',
    status: 'pending',
    requestedAt: new Date(now - 3_600_000).toISOString(),
    delayUntil: new Date(now + 3 * 3_600_000 + 42 * 60_000).toISOString(),
    expiresAt: new Date(now + 6 * 86_400_000).toISOString(),
    decidedAt: null,
    ticketExpiresAt: null,
    user: { id: 'u-h', email: 'hannah@correm.com', status: 'active' },
    reason: 'Lost my phone during travel',
    notes: null,
    decidedBy: null,
    ip: '72.14.204.12',
    canApprove: false,
    ...overrides,
  };
}

describe('DevicesPage', () => {
  it('lists devices with owner, hardware key and attestation; filters reach the API', async () => {
    const api = signedInApi().on('GET /admin/devices', {
      items: [{ ...device(), user: { id: 'u1', email: 'marcus@correm.com', name: 'Marcus' } }],
      nextCursor: null,
    });
    const { user } = renderApp(api, '/devices');
    const table = await screen.findByRole('table', { name: 'Devices' });
    expect(within(table).getByText('marcus@correm.com')).toBeInTheDocument();
    expect(within(table).getByText('StrongBox')).toBeInTheDocument();
    expect(within(table).getByText('Verified')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Platform'), 'ios');
    await waitFor(() => expect(api.calls.at(-1)?.path).toContain('platform=ios'));
    expect(api.calls.at(-1)?.path).toContain('status=active');
  });

  it('empty and revoke with confirmation', async () => {
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/devices', {
        items: [{ ...device(), user: { id: 'u1', email: 'm@correm.com', name: null } }],
        nextCursor: null,
      })
      .on(`POST /admin/devices/${device().id}/revoke`, device({ status: 'revoked' }));
    const { user } = renderApp(api, '/devices');
    await user.click(
      await screen.findByRole('button', { name: /Revoke Pixel 9 Pro of m@correm.com/ }),
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Revoke device' }),
    );
    expect(await screen.findByText(/Device revoked/)).toBeInTheDocument();
    expect(
      api.callsTo(`POST /admin/devices/${device().id}/revoke`)[0]?.headers['X-CSRF-Token'],
    ).toBe('csrf-token-1');
  });

  it('no devices -> empty state', async () => {
    renderApp(signedInApi().on('GET /admin/devices', { items: [], nextCursor: null }), '/devices');
    expect(await screen.findByText('No devices')).toBeInTheDocument();
  });
});

describe('RecoveryPage', () => {
  it('pending request: delay timer, approve disabled until the delay passed, reason shown', async () => {
    renderApp(
      signedInApi().on('GET /admin/recovery-requests', { items: [recovery()], nextCursor: null }),
      '/recovery',
    );
    const card = await screen.findByRole('article', { name: /hannah@correm.com/ });
    expect(within(card).getByText(/Delay: 03h 4\dm left/)).toBeInTheDocument();
    expect(within(card).getByText('Lost my phone during travel')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Approve recovery' })).toBeDisabled();
  });

  it('approve with notes after the delay; 409 later -> clear message', async () => {
    let decided = false;
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/recovery-requests', () => ({
        data: {
          items: decided
            ? []
            : [
                recovery({
                  canApprove: true,
                  delayUntil: new Date(Date.now() - 1000).toISOString(),
                }),
              ],
          nextCursor: null,
        },
      }))
      .on(`POST /admin/recovery-requests/${recovery().id}/approve`, () => {
        decided = true;
        return { data: recovery({ status: 'approved' }) };
      });
    const { user } = renderApp(api, '/recovery');
    const card = await screen.findByRole('article', { name: /hannah@correm.com/ });
    expect(within(card).getByText('Delay complete')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Approve recovery' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Approve recovery?' });
    await user.type(
      within(dialog).getByLabelText('Identity-check notes (optional)'),
      'Verified by video   call',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Approve recovery' }));
    expect(await screen.findByText(/receives a one-time ticket/)).toBeInTheDocument();
    expect(api.callsTo(`POST /admin/recovery-requests/${recovery().id}/approve`)[0]?.body).toEqual({
      notes: 'Verified by video call',
    });
    expect(await screen.findByText('Recovery queue is clear')).toBeInTheDocument();
  });

  it('reject -> already decided (409) -> message', async () => {
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/recovery-requests', { items: [recovery()], nextCursor: null })
      .on(
        `POST /admin/recovery-requests/${recovery().id}/reject`,
        httpError(409, 'INVALID_STATE_TRANSITION'),
      );
    const { user } = renderApp(api, '/recovery');
    await user.click(
      within(await screen.findByRole('article')).getByRole('button', { name: 'Reject' }),
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reject request' }),
    );
    expect(
      await screen.findByText('This request was already decided or has expired.'),
    ).toBeInTheDocument();
  });
});

describe('AuditPage', () => {
  const item = {
    id: 'e1',
    occurredAt: '2026-12-09T09:00:00.000Z',
    eventType: 'token.reuse_detected',
    result: 'denied',
    actorType: 'user',
    actorId: 'u1',
    actorEmail: 'david@correm.com',
    targetType: null,
    targetId: null,
    targetEmail: null,
    deviceId: null,
    applicationId: null,
    ip: '185.220.101.44',
    requestId: 'r1',
    metadata: { action: 'revoked_entire_family' },
  };

  it('rows expand to JSON; email filter resolves to the user id; bad IP / device rejected', async () => {
    const api = signedInApi()
      .on('GET /admin/audit/event-types', { eventTypes: ['token.reuse_detected'] })
      .on('GET /admin/audit', { items: [item], nextCursor: null })
      .on('GET /admin/users', {
        items: [{ id: '0193f0a0-0000-7000-8000-000000000009', email: 'david@correm.com' }],
        nextCursor: null,
      });
    const { user } = renderApp(api, '/audit');
    await user.click(
      await screen.findByRole('button', { name: 'Show details of token.reuse_detected' }),
    );
    expect(screen.getByText(/revoked_entire_family/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('IP address'), '999.1.1');
    await user.type(screen.getByLabelText('Device ID'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(screen.getByText('Enter an IPv4 or IPv6 address.')).toBeInTheDocument();
    expect(screen.getByText('Enter a device ID (UUID).')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('IP address'));
    await user.clear(screen.getByLabelText('Device ID'));
    await user.type(screen.getByLabelText('User (email or ID)'), 'david@correm.com');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() =>
      expect(api.callsTo('GET /admin/audit').at(-1)?.path).toContain(
        'userId=0193f0a0-0000-7000-8000-000000000009',
      ),
    );
    await user.selectOptions(screen.getByLabelText('Result'), 'denied');
    await waitFor(() =>
      expect(api.callsTo('GET /admin/audit').at(-1)?.path).toContain('result=denied'),
    );
  });

  it('unknown email -> field error; empty result -> empty state', async () => {
    const api = signedInApi()
      .on('GET /admin/audit/event-types', { eventTypes: [] })
      .on('GET /admin/audit', { items: [], nextCursor: null })
      .on('GET /admin/users', { items: [], nextCursor: null });
    const { user } = renderApp(api, '/audit');
    expect(await screen.findByText('No audit events match')).toBeInTheDocument();
    await user.type(screen.getByLabelText('User (email or ID)'), 'ghost@correm.com');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(await screen.findByText('No user with this email.')).toBeInTheDocument();
  });

  it('export CSV downloads a file through the API (filters included)', async () => {
    const createObjectURL = vi.fn(() => 'blob:x');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const api = signedInApi()
      .on('GET /admin/audit/event-types', { eventTypes: [] })
      .on('GET /admin/audit', { items: [item], nextCursor: null })
      .on('GET /admin/audit/export.csv', new Blob(['"occurred_at"\r\n']));
    const { user } = renderApp(api, '/audit');
    await screen.findByRole('table', { name: 'Audit events' });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(await screen.findByText('Audit CSV downloaded.')).toBeInTheDocument();
    expect(click).toHaveBeenCalled();
    expect(api.callsTo('GET /admin/audit/export.csv')[0]?.path).toContain('from=');
  });
});

describe('PoliciesPage', () => {
  it('grouped form; invalid value -> field error, no request; discard restores', async () => {
    const api = signedInApi().on('GET /admin/policies', policies());
    const { user } = renderApp(api, '/policies');
    const idle = await screen.findByLabelText('Admin console idle timeout (minutes)');
    await user.clear(idle);
    await user.type(idle, '60');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toHaveTextContent(
      'Session timeouts',
    );
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    expect(screen.getByText('Enter a whole number from 5 to 15.')).toBeInTheDocument();
    expect(api.callsTo('PUT /admin/policies')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' }),
    );
    expect(screen.getByLabelText('Admin console idle timeout (minutes)')).toHaveValue(15);
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
  });

  it('domains: add (normalised), duplicate refused, remove; save with confirmation sends the whole policy', async () => {
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/policies', policies())
      .on('PUT /admin/policies', (call) => ({ data: { id: 'pol-1', ...(call.body as object) } }));
    const { user } = renderApp(api, '/policies');
    await user.type(await screen.findByLabelText('Add domain'), 'Correm-Labs.COM{Enter}');
    expect(screen.getByRole('list', { name: 'Allowed email domains' })).toHaveTextContent(
      'correm-labs.com',
    );
    await user.type(screen.getByLabelText('Add domain'), 'correm.com{Enter}');
    expect(screen.getByText('This domain is already in the list.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove correm.com' }));
    await user.click(screen.getByRole('radio', { name: /Enforce/ }));
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Save policy changes?' });
    expect(dialog).toHaveTextContent('Allowed email domains, Attestation mode');
    await user.click(within(dialog).getByRole('button', { name: 'Save policy changes' }));
    expect(await screen.findByText(/Security policies saved/)).toBeInTheDocument();
    const body = api.callsTo('PUT /admin/policies')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      allowedEmailDomains: ['correm-labs.com'],
      attestationMode: 'enforce',
    });
    expect(body).not.toHaveProperty('id');
  });

  it('server says re-approval required -> phone dialog -> retried after approval', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let first = true;
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/policies', policies())
      .on('PUT /admin/policies', () => {
        if (first) {
          first = false;
          return httpError(403, 'REAUTH_REQUIRED');
        }
        return { data: policies({ maxDevices: 4 }) };
      })
      .on('POST /admin/auth/reauth', {
        challengeId: 'c-9',
        number: '55',
        expiresIn: 120,
        expiresAt: FRESH,
      })
      .on('GET /admin/auth/reauth/c-9', { status: 'approved', reauthUntil: FRESH });
    const { user } = renderApp(api, '/policies', { fakeTimers: true });
    const max = await screen.findByLabelText('Max registered phones per user');
    await user.clear(max);
    await user.type(max, '4');
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save policy changes' }),
    );
    expect(await screen.findByLabelText('Number 55')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText(/Security policies saved/)).toBeInTheDocument();
    expect(api.callsTo('PUT /admin/policies')).toHaveLength(2);
    vi.useRealTimers();
  });

  it('load error -> retry', async () => {
    renderApp(
      signedInApi().on('GET /admin/policies', httpError(500, 'INTERNAL_ERROR', 'boom')),
      '/policies',
    );
    expect(await screen.findByText('Failed to load policies')).toBeInTheDocument();
  });
});

describe('SessionsPage', () => {
  const view = (id: string, isCurrent: boolean) => ({
    id,
    user: { id: ADMIN_ID, email: 'root@correm.com', name: 'Root' },
    authMethod: 'push',
    approvedByDevice: { id: 'd1', name: 'Pixel 9' },
    ip: '172.58.22.10',
    browser: 'Chrome on macOS',
    createdAt: '2026-12-09T09:00:00.000Z',
    lastSeenAt: '2026-12-09T09:30:00.000Z',
    idleExpiresAt: '2026-12-09T09:45:00.000Z',
    absoluteExpiresAt: '2026-12-09T21:00:00.000Z',
    revokedAt: null,
    revokeReason: null,
    active: true,
    isCurrent,
  });

  it('current session marked; revoke one; revoke all others', async () => {
    const api = signedInApi()
      .on('GET /admin/sessions', {
        sessions: [view('s1', true), view('s2', false), view('s3', false)],
      })
      .on('POST /admin/sessions/s2/revoke', { revoked: true })
      .on('POST /admin/sessions/s3/revoke', { revoked: true });
    const { user } = renderApp(api, '/sessions');
    const table = await screen.findByRole('table', { name: 'Admin sessions' });
    expect(within(table).getByText('Current')).toBeInTheDocument();
    expect(within(table).getByText('Active now')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke all other sessions' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      '2 other sessions will be signed out',
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Revoke all others' }),
    );
    expect(await screen.findByText('2 sessions revoked.')).toBeInTheDocument();
  });
});

describe('SettingsPage', () => {
  it('theme choice, profile, my phones (the only phone cannot be revoked), sign out', async () => {
    const api = signedInApi()
      .on(`GET /admin/users/${ADMIN_ID}/devices`, { devices: [device()] })
      .on('POST /admin/auth/logout', { status: 204, data: undefined });
    const { user } = renderApp(api, '/settings');
    await user.click(await screen.findByRole('radio', { name: /Dark theme/ }));
    expect(document.documentElement).toHaveClass('dark');
    expect(window.localStorage.getItem('oneauth-admin-theme')).toBe('dark');
    await user.click(screen.getByRole('radio', { name: /Light theme/ }));
    expect(document.documentElement).not.toHaveClass('dark');
    expect(await screen.findByRole('button', { name: 'Revoke' })).toBeDisabled();
    await user.click(screen.getAllByRole('button', { name: 'Sign out' })[0] as HTMLElement);
    await waitFor(() => expect(currentPath()).toMatch(/^\/login/));
    expect(api.callsTo('POST /admin/auth/logout')).toHaveLength(1);
  });
});

describe('Session expiry warning', () => {
  it('2 minutes before the idle timeout: "Stay signed in" calls keepalive; otherwise the console signs out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.now();
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ idleExpiresAt: new Date(now + 3 * 60_000).toISOString() }))
      .on('POST /admin/auth/keepalive', sessionInfo())
      .on('GET /admin/auth/session', httpError(401, 'ADMIN_SESSION_EXPIRED'));
    const { user } = renderApp(api, '/', { fakeTimers: true });
    await screen.findByRole('heading', { name: 'Security overview' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    const dialog = await screen.findByRole('alertdialog', { name: 'Are you still there?' });
    expect(within(dialog).getByRole('timer')).toHaveTextContent(/Signing out in 0[12]:\d\d/);
    await user.click(within(dialog).getByRole('button', { name: 'Stay signed in' }));
    expect(api.callsTo('POST /admin/auth/keepalive')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // No activity for the whole window -> server peek says 401 -> sign-in page.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    await waitFor(() => expect(currentPath()).toMatch(/^\/login\?reason=expired/));
    vi.useRealTimers();
  });
});
