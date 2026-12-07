import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { App } from './App';
import type { ApiClient } from './lib/api-client';
import { ApiClientProvider } from './lib/api-context';

function renderAt(path: string) {
  const client: ApiClient = {
    request: vi.fn(() => new Promise(() => undefined)) as ApiClient['request'],
  };
  render(
    <ApiClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App apiBaseUrl="http://api.test" />
      </MemoryRouter>
    </ApiClientProvider>,
  );
  return client;
}

describe('<App />', () => {
  it('renders the shell title and the health panel on /', () => {
    const client = renderAt('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Correm OneAuth Admin' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Backend health' })).toBeInTheDocument();
    expect(client.request).toHaveBeenCalledWith('/health', expect.anything());
  });

  it('shows a not-found page for unknown routes, with a way back', async () => {
    const user = userEvent.setup();
    renderAt('/no-such-page');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Go to dashboard' }));
    expect(screen.getByRole('heading', { name: 'Backend health' })).toBeInTheDocument();
  });
});
