import { parseRedisUrl } from './redis-url.js';

describe('parseRedisUrl', () => {
  it('parses host, port, password and db', () => {
    expect(parseRedisUrl('redis://:s3cr%40t@localhost:6380/2')).toEqual({
      host: 'localhost',
      port: 6380,
      password: 's3cr@t',
      db: 2,
    });
  });

  it('defaults port 6379 and db 0, supports username and TLS', () => {
    expect(parseRedisUrl('rediss://app:pw@cache.internal')).toEqual({
      host: 'cache.internal',
      port: 6379,
      username: 'app',
      password: 'pw',
      db: 0,
      tls: {},
    });
  });

  it('rejects other protocols and invalid db indexes', () => {
    expect(() => parseRedisUrl('http://localhost:6379')).toThrow(/redis:\/\//);
    expect(() => parseRedisUrl('redis://localhost:6379/abc')).toThrow(
      /database index/,
    );
  });

  it('never includes the password in error messages', () => {
    expect(() => parseRedisUrl('http://:topsecret@localhost')).toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining('topsecret') as unknown,
      }),
    );
  });
});
