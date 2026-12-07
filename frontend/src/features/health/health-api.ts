import { ApiError, type ApiClient } from '../../lib/api-client';

/** Mirrors backend/src/health/health.service.ts (HealthReport). */
export type DependencyStatus =
  | { status: 'up'; latencyMs: number }
  | { status: 'down'; latencyMs: number; error: 'timeout' | 'unreachable' };

export interface HealthReport {
  status: 'ok' | 'error';
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
  };
  uptimeSeconds: number;
  timestamp: string;
}

function isDependency(value: unknown): value is DependencyStatus {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.status === 'up' || v.status === 'down') && typeof v.latencyMs === 'number'
  );
}

export function isHealthReport(value: unknown): value is HealthReport {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const checks = v.checks as Record<string, unknown> | undefined;
  return (
    (v.status === 'ok' || v.status === 'error') &&
    typeof checks === 'object' &&
    checks !== null &&
    isDependency(checks.database) &&
    isDependency(checks.redis)
  );
}

/** GET /health. A 503 is a valid answer ("degraded"), not a failure. */
export async function fetchHealth(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<HealthReport> {
  const { status, data } = await client.request<unknown>('/health', {
    signal,
    acceptStatuses: [503],
  });
  if (!isHealthReport(data)) {
    throw new ApiError(
      'parse',
      'The server sent an unexpected health response.',
      status,
    );
  }
  return data;
}
