import type { ApiError } from '../../lib/api-client';
import type { DependencyStatus } from './health-api';
import { useHealth, type HealthState } from './use-health';

const DEPENDENCY_LABELS = { database: 'Database (PostgreSQL)', redis: 'Cache / queue (Valkey)' };

function headline(state: HealthState): { text: string; tone: string } {
  switch (state.phase) {
    case 'loading':
      return { text: 'Checking backend…', tone: 'bg-slate-100 text-slate-700' };
    case 'ready':
      return state.report.status === 'ok'
        ? { text: 'All systems operational', tone: 'bg-emerald-100 text-emerald-800' }
        : {
            text: 'Backend is running, but some services are down',
            tone: 'bg-amber-100 text-amber-900',
          };
    case 'failed':
      return { text: errorTitle(state.error), tone: 'bg-red-100 text-red-800' };
  }
}

function errorTitle(error: ApiError): string {
  switch (error.kind) {
    case 'timeout':
      return 'Backend did not respond in time';
    case 'http':
      return `Backend returned an error (HTTP ${error.status ?? '?'})`;
    case 'parse':
      return 'Unexpected response from backend';
    default:
      return 'Cannot reach the backend';
  }
}

function DependencyRow({ name, dep }: { name: string; dep: DependencyStatus }) {
  const up = dep.status === 'up';
  return (
    <li className="flex items-center justify-between py-2">
      <span className="text-slate-700">{name}</span>
      <span
        className={`rounded px-2 py-0.5 text-sm font-medium ${
          up ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
        }`}
      >
        {up ? `Up · ${dep.latencyMs} ms` : `Down (${dep.error})`}
      </span>
    </li>
  );
}

export function HealthStatus({ apiBaseUrl }: { apiBaseUrl: string }) {
  const { state, refresh } = useHealth();
  const { text, tone } = headline(state);
  const loading = state.phase === 'loading';

  return (
    <section
      aria-labelledby="health-heading"
      aria-busy={loading}
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id="health-heading" className="text-lg font-semibold text-slate-900">
          Backend health
        </h2>
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? 'Checking…' : 'Check again'}
        </button>
      </div>

      <p role="status" className={`mt-4 rounded-md px-3 py-2 font-medium ${tone}`}>
        {text}
      </p>

      {state.phase === 'ready' && (
        <ul className="mt-4 divide-y divide-slate-100" aria-label="Service checks">
          <DependencyRow name={DEPENDENCY_LABELS.database} dep={state.report.checks.database} />
          <DependencyRow name={DEPENDENCY_LABELS.redis} dep={state.report.checks.redis} />
        </ul>
      )}

      {state.phase === 'failed' && (
        <p className="mt-4 text-sm text-slate-600">
          {state.error.message} Make sure the API is running at{' '}
          <code className="rounded bg-slate-100 px-1">{apiBaseUrl}</code>.
        </p>
      )}

      {state.phase !== 'loading' && (
        <p className="mt-4 text-xs text-slate-500">
          Last checked: {state.checkedAt.toLocaleTimeString()}
        </p>
      )}
    </section>
  );
}
