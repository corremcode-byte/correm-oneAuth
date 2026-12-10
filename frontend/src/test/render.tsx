import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { App } from '../App';
import { ApiClientProvider } from '../lib/api-context';
import type { FakeApi } from './fake-api';

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location" hidden>
      {`${location.pathname}${location.search}`}
    </output>
  );
}

/** Full app (providers + routes) at `path`, talking to the fake API. */
export function renderApp(api: FakeApi, path = '/', options: { fakeTimers?: boolean } = {}) {
  const user = options.fakeTimers
    ? userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
    : userEvent.setup();
  const view = render(
    <ApiClientProvider client={api.client}>
      <MemoryRouter initialEntries={[path]}>
        <App apiBaseUrl="http://api.test" />
        <LocationProbe />
      </MemoryRouter>
    </ApiClientProvider>,
  );
  return { user, ...view };
}

export function currentPath(container: HTMLElement = document.body): string {
  return container.querySelector('[data-testid="location"]')?.textContent ?? '';
}
