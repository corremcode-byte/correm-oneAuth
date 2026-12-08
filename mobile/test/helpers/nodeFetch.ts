import { request } from 'node:http';

/**
 * Minimal fetch over node:http for tests that talk to a REAL local HTTP
 * server. jest-expo's setup replaces globalThis.fetch with a stub, so the
 * contract test passes this implementation to ApiClient explicitly.
 * Supports what ApiClient uses: method, headers, string body, AbortSignal;
 * the response has ok / status / headers.get / text.
 */
export const nodeFetch = ((input: string, init: RequestInit = {}) =>
  new Promise<Response>((resolve, reject) => {
    const url = new URL(input);
    const headers = (init.headers ?? {}) as Record<string, string>;
    const req = request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: {
              get: (name: string) => {
                const v = res.headers[name.toLowerCase()];
                return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v;
              },
            },
            text: async () => text,
          } as unknown as Response);
        });
      },
    );
    req.on('error', (e) => reject(new TypeError(`Network request failed: ${e.message}`)));
    init.signal?.addEventListener('abort', () => {
      req.destroy();
      reject(new DOMException('Aborted', 'AbortError'));
    });
    if (typeof init.body === 'string') req.write(init.body);
    req.end();
  })) as unknown as typeof fetch;
