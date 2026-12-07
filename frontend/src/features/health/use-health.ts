import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api-client';
import { useApiClient } from '../../lib/api-context';
import { fetchHealth, type HealthReport } from './health-api';

export type HealthState =
  | { phase: 'loading' }
  | { phase: 'ready'; report: HealthReport; checkedAt: Date }
  | { phase: 'failed'; error: ApiError; checkedAt: Date };

/**
 * Loads backend health once on mount; `refresh` re-checks.
 * - ignores refresh while a check is running (no duplicate requests)
 * - aborts the in-flight request on unmount (no state updates after unmount)
 */
export function useHealth() {
  const client = useApiClient();
  // Initial state is already "loading", so the mount effect never needs a
  // synchronous setState (react-hooks/set-state-in-effect).
  const [state, setState] = useState<HealthState>({ phase: 'loading' });
  const inFlight = useRef<AbortController | null>(null);

  /** Starts a request tracked by `controller`; state is only set asynchronously. */
  const load = useCallback(
    (controller: AbortController): void => {
      inFlight.current = controller;
      fetchHealth(client, controller.signal)
        .then((report) => {
          if (!controller.signal.aborted) {
            setState({ phase: 'ready', report, checkedAt: new Date() });
          }
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            setState({
              phase: 'failed',
              error:
                error instanceof ApiError
                  ? error
                  : new ApiError('network', 'Cannot reach the server.'),
              checkedAt: new Date(),
            });
          }
        })
        .finally(() => {
          if (inFlight.current === controller) inFlight.current = null;
        });
    },
    [client],
  );

  /** "Check again" button: shows loading, then re-fetches. Duplicate clicks are ignored. */
  const refresh = useCallback(() => {
    if (inFlight.current) return;
    setState({ phase: 'loading' });
    load(new AbortController());
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller);
    return () => {
      controller.abort();
      if (inFlight.current === controller) inFlight.current = null;
    };
  }, [load]);

  return { state, refresh };
}
