import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, type ApiClient, type ApiResponse } from '../../lib/api-client';
import { ApiClientProvider } from '../../lib/api-context';
import type { HealthReport } from './health-api';
import { HealthStatus } from './HealthStatus';

const API = 'http://api.test';

function report(overrides: Partial<HealthReport['checks']> = {}): HealthReport {
  const checks: HealthReport['checks'] = {
    database: { status: 'up', latencyMs: 3 },
    redis: { status: 'up', latencyMs: 1 },
    ...overrides,
  };
  const ok = checks.database.status === 'up' && checks.redis.status === 'up';
  return {
    status: ok ? 'ok' : 'error',
    checks,
    uptimeSeconds: 42,
    timestamp: new Date().toISOString(),
  };
}

function renderWith(request: ApiClient['request']) {
  const client: ApiClient = { request: vi.fn(request) as ApiClient['request'] };
  render(
    <ApiClientProvider client={client}>
      <HealthStatus apiBaseUrl={API} />
    </ApiClientProvider>,
  );
  return client;
}

const resolveWith =
  (status: number, data: unknown): ApiClient['request'] =>
  <T,>() =>
    Promise.resolve({ status, data } as ApiResponse<T>);

describe('<HealthStatus />', () => {
  it('shows a loading state and disables the button while checking', () => {
    renderWith(() => new Promise(() => undefined));
    expect(screen.getByRole('status')).toHaveTextContent('Checking backend');
    expect(screen.getByRole('button', { name: /checking/i })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Backend health' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('happy path: shows operational status with each dependency', async () => {
    renderWith(resolveWith(200, report()));
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Service checks' });
    expect(list).toHaveTextContent('Database (PostgreSQL)');
    expect(list).toHaveTextContent('Up · 3 ms');
    expect(list).toHaveTextContent('Up · 1 ms');
    expect(screen.getByText(/Last checked/)).toBeInTheDocument();
  });

  it('degraded (503): explains which service is down', async () => {
    renderWith(
      resolveWith(503, report({ redis: { status: 'down', latencyMs: 2000, error: 'timeout' } })),
    );
    expect(
      await screen.findByText('Backend is running, but some services are down'),
    ).toBeInTheDocument();
    expect(screen.getByText('Down (timeout)')).toBeInTheDocument();
  });

  it('network failure: tells the user the backend is unreachable', async () => {
    renderWith(() => Promise.reject(new ApiError('network', 'Cannot reach the server.')));
    expect(await screen.findByText('Cannot reach the backend')).toBeInTheDocument();
    expect(screen.getByText(API)).toBeInTheDocument();
  });

  it('timeout: shows a specific message', async () => {
    renderWith(() =>
      Promise.reject(new ApiError('timeout', 'The server took too long to respond.')),
    );
    expect(await screen.findByText('Backend did not respond in time')).toBeInTheDocument();
  });

  it('server error (HTTP 500): shows the status code', async () => {
    renderWith(() => Promise.reject(new ApiError('http', 'Request failed with HTTP 500.', 500)));
    expect(await screen.findByText('Backend returned an error (HTTP 500)')).toBeInTheDocument();
  });

  it('unexpected/empty body: shows a parse error instead of crashing', async () => {
    renderWith(resolveWith(200, { hello: 'world' }));
    expect(await screen.findByText('Unexpected response from backend')).toBeInTheDocument();
  });

  it('retry: "Check again" recovers after a failure', async () => {
    const user = userEvent.setup();
    let calls = 0;
    const client = renderWith(<T,>() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new ApiError('network', 'Cannot reach the server.'))
        : Promise.resolve({ status: 200, data: report() } as ApiResponse<T>);
    });
    await screen.findByText('Cannot reach the backend');
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    expect(client.request).toHaveBeenCalledTimes(2);
  });

  it('double-click: sends only one request while a check is running', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    let calls = 0;
    const client = renderWith(<T,>() => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ status: 200, data: report() } as ApiResponse<T>);
      return new Promise<ApiResponse<T>>((resolve) => {
        release = () => resolve({ status: 200, data: report() } as ApiResponse<T>);
      });
    });
    const button = await screen.findByRole('button', { name: 'Check again' });
    await user.dblClick(button);
    await user.click(button);
    expect(client.request).toHaveBeenCalledTimes(2);
    release?.();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled());
  });

  it('aborts the in-flight request when unmounted', () => {
    let captured: AbortSignal | undefined;
    const client: ApiClient = {
      request: vi.fn((_path: string, options?: { signal?: AbortSignal }) => {
        captured = options?.signal;
        return new Promise(() => undefined);
      }) as ApiClient['request'],
    };
    const { unmount } = render(
      <ApiClientProvider client={client}>
        <HealthStatus apiBaseUrl={API} />
      </ApiClientProvider>,
    );
    unmount();
    expect(captured?.aborted).toBe(true);
  });
});
