/**
 * Single entry point for all HTTP calls to the OneAuth backend.
 * - base URL + timeout from config
 * - credentials: 'include' (admin session cookie arrives in Phase 6)
 * - typed errors: network | timeout | aborted | http | parse
 */

export type ApiErrorKind = 'network' | 'timeout' | 'aborted' | 'http' | 'parse';

export class ApiError extends Error {
  constructor(
    public readonly kind: ApiErrorKind,
    message: string,
    public readonly status?: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiResponse<T> {
  status: number;
  data: T;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Non-2xx statuses that still carry a meaningful JSON body (e.g. 503 from /health). */
  acceptStatuses?: number[];
}

export interface ApiClientOptions {
  baseUrl: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export interface ApiClient {
  request<T>(path: string, options?: RequestOptions): Promise<ApiResponse<T>>;
}

export function createApiClient({
  baseUrl,
  timeoutMs,
  fetchImpl,
}: ApiClientOptions): ApiClient {
  return {
    async request<T>(
      path: string,
      options: RequestOptions = {},
    ): Promise<ApiResponse<T>> {
      const doFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onCallerAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onCallerAbort, { once: true });

      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${path}`, {
          method: options.method ?? 'GET',
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            ...(options.body !== undefined
              ? { 'Content-Type': 'application/json' }
              : {}),
          },
          body:
            options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        });
      } catch {
        if (timedOut) {
          throw new ApiError('timeout', 'The server took too long to respond.');
        }
        if (options.signal?.aborted) {
          throw new ApiError('aborted', 'The request was cancelled.');
        }
        throw new ApiError('network', 'Cannot reach the server.');
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onCallerAbort);
      }

      const data = await readJson(response);
      const accepted =
        response.ok || (options.acceptStatuses ?? []).includes(response.status);

      if (!accepted) {
        throw new ApiError(
          'http',
          `Request failed with HTTP ${response.status}.`,
          response.status,
          data,
        );
      }
      if (data === undefined) {
        throw new ApiError(
          'parse',
          'The server sent an unexpected response.',
          response.status,
        );
      }
      return { status: response.status, data: data as T };
    },
  };
}

async function readJson(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) return undefined;
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}
