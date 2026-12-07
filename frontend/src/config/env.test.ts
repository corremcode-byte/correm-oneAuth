import { ConfigError, parseConfig } from './env';

describe('parseConfig', () => {
  it('reads the API base URL and strips trailing slashes', () => {
    expect(parseConfig({ VITE_API_BASE_URL: 'http://localhost:3000/' })).toEqual({
      apiBaseUrl: 'http://localhost:3000',
      apiTimeoutMs: 10_000,
    });
  });

  it('accepts a custom timeout', () => {
    expect(
      parseConfig({ VITE_API_BASE_URL: 'https://auth.correm.com', VITE_API_TIMEOUT_MS: '5000' })
        .apiTimeoutMs,
    ).toBe(5000);
  });

  it.each([
    [{}, /missing/],
    [{ VITE_API_BASE_URL: '   ' }, /missing/],
    [{ VITE_API_BASE_URL: 'not a url' }, /valid http/],
    [{ VITE_API_BASE_URL: 'ftp://x.y' }, /valid http/],
    [{ VITE_API_BASE_URL: 'http://x.y', VITE_API_TIMEOUT_MS: 'abc' }, /between/],
    [{ VITE_API_BASE_URL: 'http://x.y', VITE_API_TIMEOUT_MS: '10' }, /between/],
  ])('rejects invalid config %#', (raw, message) => {
    expect(() => parseConfig(raw)).toThrow(ConfigError);
    expect(() => parseConfig(raw)).toThrow(message);
  });
});
