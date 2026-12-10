/**
 * A minimal `fetch` built on node:http, for the opt-in system test only.
 *
 * Why: the jest-expo preset installs Expo's "winter" runtime, which replaces
 * the global `fetch` with Expo's native-module fetch (stubbed in Jest). The
 * system test must reach a real backend, so it passes this implementation to
 * ApiClient and uses it for its own admin-console calls.
 *
 * Supports what ApiClient and the test use: method, headers, string/bytes
 * body, AbortSignal, and a Response-like result (status, ok, headers.get,
 * text, json, arrayBuffer). Plain http only (local dev backend).
 */
import { Agent, request } from 'node:http';

// No keep-alive: Node 24's default agent reuses idle sockets, and a socket the
// server already closed (keepAliveTimeout) fails the next request with ECONNRESET.
const agent = new Agent({ keepAlive: false });

export interface NodeResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function headerRecord(init: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init) return out;
  if (Array.isArray(init)) {
    for (const [k, v] of init) out[k] = v;
  } else if (typeof (init as Headers).forEach === 'function') {
    (init as Headers).forEach((v, k) => {
      out[k] = v;
    });
  } else {
    Object.assign(out, init as Record<string, string>);
  }
  return out;
}

export function nodeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<NodeResponse> {
  const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
  if (url.protocol !== 'http:') throw new Error('nodeFetch supports http only');
  const body = init.body as string | Uint8Array | null | undefined;
  const payload = body === null || body === undefined ? undefined : typeof body === 'string' ? Buffer.from(body) : Buffer.from(body);
  const headers = headerRecord(init.headers);
  if (payload) headers['Content-Length'] = String(payload.length);

  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: init.method ?? 'GET', headers, agent, signal: init.signal ?? undefined },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const status = res.statusCode ?? 0;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            headers: {
              get(name: string) {
                const v = res.headers[name.toLowerCase()];
                if (v === undefined) return null;
                return Array.isArray(v) ? v.join(', ') : String(v);
              },
            },
            text: async () => buf.toString('utf8'),
            json: async () => JSON.parse(buf.toString('utf8')) as unknown,
            arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
