import { screen, waitFor } from '@testing-library/react';
import { FakeApi, httpError, signedInApi } from './test/fake-api';
import { currentPath, renderApp } from './test/render';

describe('<App /> routing and guards', () => {
  it('/status is public and shows the backend health panel', async () => {
    const api = new FakeApi()
      .on('GET /admin/me', httpError(401, 'UNAUTHENTICATED'))
      .on('GET /health', {
        status: 'ok',
        checks: { database: { status: 'up', latencyMs: 2 }, redis: { status: 'up', latencyMs: 1 } },
        uptimeSeconds: 1,
        timestamp: '2026-12-09T10:00:00.000Z',
      });
    renderApp(api, '/status');
    expect(
      screen.getByRole('heading', { level: 1, name: 'Correm OneAuth Admin' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
  });

  it('signed out: every console page redirects to /login and remembers the page', async () => {
    const api = new FakeApi().on('GET /admin/me', httpError(401, 'UNAUTHENTICATED'));
    renderApp(api, '/users?status=active');
    expect(
      await screen.findByRole('heading', { name: 'Sign in to Admin Console' }),
    ).toBeInTheDocument();
    expect(currentPath()).toBe('/login?next=%2Fusers%3Fstatus%3Dactive');
  });

  it('while the session check runs, a loading indicator is shown (no flash of the login page)', () => {
    const api = new FakeApi().on('GET /admin/me', () => new Promise(() => undefined));
    renderApp(api, '/');
    expect(screen.getByRole('status', { name: 'Checking your session' })).toBeInTheDocument();
  });

  it('signed in: unknown routes show the not-found page inside the shell, with a way back', async () => {
    const { user } = renderApp(signedInApi(), '/no-such-page');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Go to dashboard' }));
    expect(await screen.findByRole('heading', { name: 'Security overview' })).toBeInTheDocument();
  });

  it('signed in on /login -> goes to the dashboard', async () => {
    renderApp(signedInApi(), '/login');
    await waitFor(() => expect(currentPath()).toBe('/'));
  });
});
