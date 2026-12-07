import type { IncomingMessage, ServerResponse } from 'node:http';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import {
  REDACT_PATHS,
  buildLoggerParams,
  resolveRequestId,
  safePath,
} from './logger.config.js';

function fakeReqRes(requestId?: string) {
  const headers: Record<string, string> = {};
  const req = {
    headers: requestId ? { 'x-request-id': requestId } : {},
  } as unknown as IncomingMessage;
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  } as unknown as ServerResponse;
  return { req, res, headers };
}

describe('logger config', () => {
  it('redacts secrets, tokens, OTPs and auth headers', () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const logger = pino(
      { redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' } },
      stream,
    );

    logger.info({
      req: { headers: { authorization: 'Bearer abc.def', cookie: 'sid=xyz' } },
      body: {
        password: 'hunter2hunter2',
        otp: '482913',
        refreshToken: 'rt-secret',
        secret: 'JBSWY3DPEHPK3PXP',
      },
    });

    const output = lines.join('');
    for (const secret of [
      'Bearer abc.def',
      'sid=xyz',
      'hunter2hunter2',
      '482913',
      'rt-secret',
      'JBSWY3DPEHPK3PXP',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[REDACTED]');
  });

  it('strips query strings (they may carry invite/reset tokens)', () => {
    expect(safePath('/invites/accept?token=abc')).toBe('/invites/accept');
    expect(safePath('/health')).toBe('/health');
    expect(safePath(undefined)).toBe('');
  });

  it('re-uses a well-formed incoming X-Request-Id', () => {
    const { req, res, headers } = fakeReqRes('req-12345678');
    expect(resolveRequestId(req, res)).toBe('req-12345678');
    expect(headers['x-request-id']).toBe('req-12345678');
  });

  it('replaces a malformed X-Request-Id with a fresh UUID (log injection guard)', () => {
    const { req, res } = fakeReqRes('bad id\nwith newline');
    expect(resolveRequestId(req, res)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('uses pretty output only in development', () => {
    const dev = buildLoggerParams({
      NODE_ENV: 'development',
      LOG_LEVEL: 'debug',
    });
    const prod = buildLoggerParams({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
    });
    expect(dev.pinoHttp).toHaveProperty('transport');
    expect(prod.pinoHttp).not.toHaveProperty('transport');
    expect(prod.pinoHttp).toHaveProperty('level', 'info');
  });
});
