import { ApiError, createApiClient } from './api-client';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchImpl: typeof fetch, timeoutMs = 1_000) {
  return createApiClient({ baseUrl: 'http://api.test', timeoutMs, fetchImpl });
}

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('expected the request to fail');
}

describe('api client', () => {
  it('GETs JSON from baseUrl + path with credentials included', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, { a: 1 }));
    const res = await client(fetchImpl).request<{ a: number }>('/health');
    expect(res).toMatchObject({ status: 200, data: { a: 1 } });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://api.test/health');
    expect(init?.credentials).toBe('include');
    expect(init?.method).toBe('GET');
  });

  it('sends a JSON body with content-type', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(201, { ok: true }));
    await client(fetchImpl).request('/x', { method: 'POST', body: { name: 'n' } });
    const init = fetchImpl.mock.calls[0]![1]!;
    expect(init.body).toBe('{"name":"n"}');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('throws kind=http with status and body for non-2xx', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(500, { statusCode: 500, message: 'Internal server error' }));
    const error = await captureError(client(fetchImpl).request('/x'));
    expect(error.kind).toBe('http');
    expect(error.status).toBe(500);
    expect(error.body).toEqual({ statusCode: 500, message: 'Internal server error' });
  });

  it('returns accepted non-2xx statuses (e.g. 503 health) as data', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(503, { status: 'error' }));
    const res = await client(fetchImpl).request('/health', { acceptStatuses: [503] });
    expect(res.status).toBe(503);
  });

  it('throws kind=network when the server is unreachable', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    const error = await captureError(client(fetchImpl).request('/x'));
    expect(error.kind).toBe('network');
  });

  it('throws kind=timeout when the server is too slow', async () => {
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    });
    const error = await captureError(client(fetchImpl, 1_000).request('/slow'));
    expect(error.kind).toBe('timeout');
  });

  it('throws kind=aborted when the caller cancels', async () => {
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    });
    const controller = new AbortController();
    const pending = client(fetchImpl, 5_000).request('/x', { signal: controller.signal });
    controller.abort();
    const error = await captureError(pending);
    expect(error.kind).toBe('aborted');
  });

  it('throws kind=parse for a 2xx non-JSON response', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('<html>proxy page</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    const error = await captureError(client(fetchImpl).request('/x'));
    expect(error.kind).toBe('parse');
  });
});
