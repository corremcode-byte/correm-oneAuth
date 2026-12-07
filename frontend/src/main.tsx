import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { ConfigError, loadConfig } from './config/env';
import './index.css';
import { createApiClient } from './lib/api-client';
import { ApiClientProvider } from './lib/api-context';

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found.');
const root = createRoot(container);

try {
  const config = loadConfig();
  const client = createApiClient({
    baseUrl: config.apiBaseUrl,
    timeoutMs: config.apiTimeoutMs,
  });
  root.render(
    <StrictMode>
      <ApiClientProvider client={client}>
        <BrowserRouter>
          <App apiBaseUrl={config.apiBaseUrl} />
        </BrowserRouter>
      </ApiClientProvider>
    </StrictMode>,
  );
} catch (error) {
  // Misconfiguration: show a clear message instead of a blank page.
  root.render(
    <div role="alert" style={{ padding: 24, fontFamily: 'sans-serif' }}>
      <h1>Correm OneAuth Admin - configuration error</h1>
      <p>{error instanceof ConfigError ? error.message : 'Unexpected startup error.'}</p>
    </div>,
  );
}
