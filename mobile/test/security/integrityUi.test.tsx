import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { ApiError } from '../../src/api/errors';
import { userMessage } from '../../src/features/errors/messages';
import { integrityVerdict, useIntegrityStore } from '../../src/stores/integrityStore';
import { IntegrityBanner, IntegrityGate } from '../../src/ui/IntegrityBanner';
import ApprovalsRoute from '../../app/(app)/(tabs)/approvals';
import BackupRoute from '../../app/(app)/backup/index';

afterEach(() => {
  useIntegrityStore.getState().reset();
});

describe('integrity verdict (server verdict + admin mode)', () => {
  it.each([
    [null, null, 'ok'],
    ['enforce', 'passed', 'ok'],
    ['enforce', 'unverified', 'ok'],
    ['off', 'failed', 'ok'],
    ['monitor', 'failed', 'warn'],
    [null, 'failed', 'warn'],
    ['enforce', 'failed', 'block'],
  ] as const)('mode %s + status %s -> %s', (mode, status, verdict) => {
    expect(integrityVerdict(mode, status)).toBe(verdict);
  });
});

describe('IntegrityBanner / IntegrityGate', () => {
  it('monitor: warning banner, content still available', async () => {
    useIntegrityStore.setState({ mode: 'monitor', deviceStatus: 'failed' });
    await render(
      <>
        <IntegrityBanner />
        <IntegrityGate testID="gate">
          <Text testID="content">secret feature</Text>
        </IntegrityGate>
      </>,
    );
    expect(screen.getByTestId('integrity-warning')).toHaveTextContent('did not pass the security check', { exact: false });
    expect(screen.getByTestId('content')).toBeTruthy();
    expect(screen.queryByTestId('integrity-blocked')).toBeNull();
  });

  it('enforce: sensitive feature replaced by the blocked state; no banner duplication', async () => {
    useIntegrityStore.setState({ mode: 'enforce', deviceStatus: 'failed' });
    await render(
      <>
        <IntegrityBanner />
        <IntegrityGate testID="gate">
          <Text testID="content">secret feature</Text>
        </IntegrityGate>
      </>,
    );
    expect(screen.queryByTestId('content')).toBeNull();
    expect(screen.getByTestId('integrity-blocked')).toHaveTextContent('Blocked on this phone', { exact: false });
    expect(screen.queryByTestId('integrity-warning')).toBeNull();
  });

  it('healthy device: nothing shown', async () => {
    useIntegrityStore.setState({ mode: 'enforce', deviceStatus: 'passed' });
    await render(
      <>
        <IntegrityBanner />
        <IntegrityGate testID="gate">
          <Text testID="content">ok</Text>
        </IntegrityGate>
      </>,
    );
    expect(screen.queryByTestId('integrity-warning')).toBeNull();
    expect(screen.getByTestId('content')).toBeTruthy();
  });

  it('approvals and backup routes are gated in enforce mode', async () => {
    useIntegrityStore.setState({ mode: 'enforce', deviceStatus: 'failed' });
    const approvals = await render(<ApprovalsRoute />);
    expect(screen.getByTestId('integrity-blocked')).toBeTruthy();
    expect(screen.getByTestId('approvals-screen')).toBeTruthy();
    await approvals.unmount();
    await render(<BackupRoute />);
    expect(screen.getByTestId('backup-screen')).toBeTruthy();
    expect(screen.getByTestId('integrity-blocked')).toBeTruthy();
  });
});

describe('enforce-mode registration error', () => {
  it('ATTESTATION_FAILED gets a clear, non-technical message', () => {
    const error = new ApiError({ kind: 'http', status: 403, code: 'ATTESTATION_FAILED', message: 'Forbidden' } as never);
    expect(userMessage(error)).toContain('did not pass the security check');
  });
});
