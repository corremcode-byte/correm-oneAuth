import { act, screen, within } from '@testing-library/react';
import { ApiError } from '../lib/api-client';
import { httpError, policies, sessionInfo, signedInApi } from '../test/fake-api';
import { currentPath, renderApp } from '../test/render';

/** Final phase: risk & abuse rules editor on the Policies page. */
const FRESH = new Date(Date.now() + 4 * 60_000).toISOString();

async function openRisk(api = signedInApi().on('GET /admin/policies', policies())) {
  const view = renderApp(api, '/policies');
  const group = await screen.findByRole('region', { name: 'Risk & abuse rules' });
  return { ...view, api, group };
}

async function setNumber(user: ReturnType<typeof renderApp>['user'], label: string, value: string) {
  const input = screen.getByLabelText(label);
  await user.clear(input);
  if (value) await user.type(input, value);
}

describe('PoliciesPage — risk & abuse rules', () => {
  it('shows every rule with the stored values and the server limits as hints', async () => {
    const { group } = await openRisk();
    expect(within(group).getByRole('switch', { name: 'Risk rules on' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByLabelText('Accounts failing from one IP')).toHaveValue(10);
    expect(within(group).getByLabelText('IPs failing on one account')).toHaveValue(10);
    expect(within(group).getByLabelText('Stuffing window (minutes)')).toHaveValue(15);
    expect(within(group).getByLabelText('Lock duration (minutes)')).toHaveValue(30);
    expect(within(group).getByLabelText('Denied approvals before an alert')).toHaveValue(5);
    expect(within(group).getByLabelText('New phones before an alert')).toHaveValue(3);
    expect(within(group).getByLabelText('New-phone window (minutes)')).toHaveValue(1440);
    expect(within(group).getByLabelText('Travel window (minutes)')).toHaveValue(60);
    expect(within(group).getByLabelText('Email interval (minutes)')).toHaveValue(30);
    expect(within(group).getByText('5–10080')).toBeInTheDocument();
  });

  it('validation: out-of-range / empty values -> field errors, no request', async () => {
    const { user, api } = await openRisk();
    await setNumber(user, 'Lock duration (minutes)', '0');
    await setNumber(user, 'Accounts failing from one IP', '');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toHaveTextContent('Risk & abuse rules');
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    expect(screen.getByText('Enter a whole number from 1 to 1440.')).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number from 3 to 1000.')).toBeInTheDocument();
    expect(await screen.findByText('Fix the highlighted fields first.')).toBeInTheDocument();
    expect(api.callsTo('PUT /admin/policies')).toHaveLength(0);
  });

  it('master switch off shows a warning; save sends the whole riskPolicy once (double click safe)', async () => {
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/policies', policies())
      .on('PUT /admin/policies', (call) => ({ data: { id: 'pol-1', ...(call.body as object) } }));
    const { user } = await openRisk(api);
    await user.click(screen.getByRole('switch', { name: 'Risk rules on' }));
    expect(screen.getByText('Risk rules are off')).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Impossible travel alerts' }));
    await setNumber(user, 'Lock duration (minutes)', '45');
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Save policy changes?' });
    expect(dialog).toHaveTextContent('Risk & abuse rules');
    const confirm = within(dialog).getByRole('button', { name: 'Save policy changes' });
    await user.dblClick(confirm);
    expect(await screen.findByText(/Security policies saved/)).toBeInTheDocument();
    const puts = api.callsTo('PUT /admin/policies');
    expect(puts).toHaveLength(1);
    expect((puts[0]?.body as { riskPolicy: unknown }).riskPolicy).toEqual({
      ...policies().riskPolicy,
      enabled: false,
      impossibleTravelEnabled: false,
      stuffingLockMinutes: 45,
    });
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
  });

  it('server field error is shown on the field; network failure -> error toast, changes kept', async () => {
    let call = 0;
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/policies', policies())
      .on('PUT /admin/policies', () => {
        call += 1;
        return call === 1
          ? httpError(400, 'VALIDATION_FAILED', 'Invalid request.', {
              issues: [{ path: 'riskPolicy.stuffingWindowMinutes', message: 'Too big' }],
            })
          : new ApiError('network', 'Cannot reach the server.');
      });
    const { user } = await openRisk(api);
    await setNumber(user, 'Stuffing window (minutes)', '20');
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save policy changes' }));
    expect(await screen.findByText('Invalid request.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save policy changes' }));
    expect(await screen.findByText(/Cannot reach the OneAuth server/)).toBeInTheDocument();
    expect(screen.getByLabelText('Stuffing window (minutes)')).toHaveValue(20);
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
  });

  it('re-approval required -> phone approval -> saved', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let first = true;
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/policies', policies())
      .on('PUT /admin/policies', (c) => {
        if (first) {
          first = false;
          return httpError(403, 'REAUTH_REQUIRED');
        }
        return { data: { id: 'pol-1', ...(c.body as object) } };
      })
      .on('POST /admin/auth/reauth', { challengeId: 'c-7', number: '31', expiresIn: 120, expiresAt: FRESH })
      .on('GET /admin/auth/reauth/c-7', { status: 'approved', reauthUntil: FRESH });
    const { user } = renderApp(api, '/policies', { fakeTimers: true });
    await screen.findByRole('region', { name: 'Risk & abuse rules' });
    await setNumber(user, 'Email interval (minutes)', '60');
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save policy changes' }));
    expect(await screen.findByLabelText('Number 31')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText(/Security policies saved/)).toBeInTheDocument();
    const last = api.callsTo('PUT /admin/policies').at(-1)?.body as { riskPolicy: { alertEmailIntervalMinutes: number } };
    expect(last.riskPolicy.alertEmailIntervalMinutes).toBe(60);
    vi.useRealTimers();
  });

  it('expired admin session while saving -> back to sign-in', async () => {
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/policies', policies())
      .on('PUT /admin/policies', httpError(401, 'ADMIN_SESSION_EXPIRED', 'Your admin session has ended.'));
    const { user } = await openRisk(api);
    await setNumber(user, 'Travel window (minutes)', '90');
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save policy changes' }));
    expect(await screen.findByText(/Your admin session ended/)).toBeInTheDocument();
    // Back to sign-in, returning to the Policies page afterwards.
    expect(currentPath()).toMatch(/^\/login\?/);
    expect(currentPath()).toContain('reason=expired');
    expect(currentPath()).toContain('next=%2Fpolicies');
  });

  it('older server without riskPolicy: explanation instead of fields; other groups still save', async () => {
    const { riskPolicy: _r, ...old } = policies();
    const api = signedInApi()
      .on('GET /admin/me', sessionInfo({ reauthUntil: FRESH }))
      .on('GET /admin/policies', old)
      .on('PUT /admin/policies', (c) => ({ data: { id: 'pol-1', ...(c.body as object) } }));
    const { user, group } = await openRisk(api);
    expect(within(group).getByText('Not available')).toBeInTheDocument();
    expect(within(group).queryByLabelText('Lock duration (minutes)')).not.toBeInTheDocument();
    await setNumber(user, 'Max registered phones per user', '4');
    await user.click(screen.getByRole('button', { name: 'Save policy changes' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save policy changes' }));
    expect(await screen.findByText(/Security policies saved/)).toBeInTheDocument();
    expect(api.callsTo('PUT /admin/policies')[0]?.body).not.toHaveProperty('riskPolicy');
  });
});
