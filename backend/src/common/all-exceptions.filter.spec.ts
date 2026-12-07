import {
  type ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  MethodNotAllowedException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import {
  AllExceptionsFilter,
  isDatabaseUnavailable,
  mapException,
} from './all-exceptions.filter.js';
import { ApiError, ErrorCode } from './errors.js';

interface FakeRes {
  headersSent: boolean;
  headers: Record<string, string>;
  setHeader: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
}

interface Body {
  statusCode: number;
  error: { code: string; message: string; details?: unknown };
  requestId?: string;
}

function fakeRes(headersSent = false): FakeRes {
  const res: FakeRes = {
    headersSent,
    headers: {},
    setHeader: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
  };
  res.setHeader.mockImplementation((name: string, value: string) => {
    res.headers[name] = value;
  });
  res.status.mockReturnValue(res);
  return res;
}

function host(
  res: FakeRes,
  req: Record<string, unknown> = { id: 'req-12345678' },
): ArgumentsHost {
  return {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
  } as unknown as ArgumentsHost;
}

function run(
  exception: unknown,
  req?: Record<string, unknown>,
): { res: FakeRes; body: Body } {
  const res = fakeRes();
  new AllExceptionsFilter().catch(exception, host(res, req));
  return { res, body: res.json.mock.calls[0]?.[0] as Body };
}

function prismaError(
  code: string,
  name = 'PrismaClientKnownRequestError',
): Error {
  return Object.assign(
    new Error('Can not reach database server at 10.0.0.1:5432 (secret query)'),
    { name, code },
  );
}

describe('isDatabaseUnavailable', () => {
  it.each([
    'P1001',
    'P1002',
    'P1008',
    'P1017',
    'P2024',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENOTFOUND',
    'EAI_AGAIN',
  ])('is true for PrismaClientKnownRequestError code %s', (code) => {
    expect(isDatabaseUnavailable(prismaError(code))).toBe(true);
  });

  it('is true for PrismaClientInitializationError regardless of code', () => {
    expect(
      isDatabaseUnavailable({ name: 'PrismaClientInitializationError' }),
    ).toBe(true);
  });

  it('is false for other Prisma codes (e.g. P2002 unique violation, P2025)', () => {
    expect(isDatabaseUnavailable(prismaError('P2002'))).toBe(false);
    expect(isDatabaseUnavailable(prismaError('P2025'))).toBe(false);
  });

  it('is false for a non-Prisma error with a socket code and for non-objects', () => {
    expect(
      isDatabaseUnavailable(
        Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
      ),
    ).toBe(false);
    expect(isDatabaseUnavailable(null)).toBe(false);
    expect(isDatabaseUnavailable(undefined)).toBe(false);
    expect(isDatabaseUnavailable('P1001')).toBe(false);
    expect(
      isDatabaseUnavailable({
        name: 'PrismaClientKnownRequestError',
        code: 1001,
      }),
    ).toBe(false);
  });
});

describe('mapException', () => {
  it('passes ApiError through incl. details and retryAfterSeconds', () => {
    const mapped = mapException(
      new ApiError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.VALIDATION_FAILED,
        'Bad.',
        [{ field: 'email', message: 'required' }],
      ),
    );
    expect(mapped).toEqual({
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Bad.',
      details: [{ field: 'email', message: 'required' }],
      retryAfterSeconds: undefined,
    });
    expect(mapException(ApiError.rateLimited(7)).retryAfterSeconds).toBe(7);
  });

  it('maps ThrottlerException to 429 RATE_LIMITED', () => {
    expect(mapException(new ThrottlerException())).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
    });
  });

  it('maps body-parser entity.too.large to 413 PAYLOAD_TOO_LARGE', () => {
    expect(
      mapException({ type: 'entity.too.large', status: 413 }),
    ).toMatchObject({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'The request body is too large.',
    });
  });

  it('maps body-parser entity.parse.failed to 400 INVALID_JSON', () => {
    const error = Object.assign(new SyntaxError('Unexpected token'), {
      type: 'entity.parse.failed',
      status: 400,
      body: '{"password":"x',
    });
    expect(mapException(error)).toMatchObject({
      status: 400,
      code: 'INVALID_JSON',
      message: 'The request body is not valid JSON.',
    });
  });

  it('maps unsupported charset / encoding / 415 to UNSUPPORTED_MEDIA_TYPE', () => {
    for (const err of [
      { type: 'charset.unsupported', status: 415 },
      { type: 'encoding.unsupported', status: 415 },
      { type: 'whatever', status: 415 },
    ]) {
      expect(mapException(err)).toMatchObject({
        status: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
      });
    }
  });

  it('maps a Nest BadRequestException caused by SyntaxError to INVALID_JSON without echoing input', () => {
    const exception = new BadRequestException(
      'Unexpected token } in body {"password":"hunter2-SECRET"',
      {
        cause: new SyntaxError('bad json'),
      },
    );
    const mapped = mapException(exception);
    expect(mapped).toMatchObject({
      status: 400,
      code: 'INVALID_JSON',
      message: 'The request body is not valid JSON.',
    });
    expect(JSON.stringify(mapped)).not.toContain('hunter2-SECRET');
  });

  it('maps a 400 whose message mentions JSON to INVALID_JSON', () => {
    expect(
      mapException(new BadRequestException('Unexpected end of JSON input'))
        .code,
    ).toBe('INVALID_JSON');
  });

  it('maps a plain BadRequestException to VALIDATION_FAILED with the safe message', () => {
    const mapped = mapException(
      new BadRequestException('field x has value secret123'),
    );
    expect(mapped).toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'The request is invalid.',
    });
    expect(JSON.stringify(mapped)).not.toContain('secret123');
  });

  it('maps Nest NotFound / Unauthorized / Forbidden / MethodNotAllowed to stable codes', () => {
    expect(mapException(new NotFoundException('Cannot GET /x'))).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Not found.',
    });
    expect(mapException(new UnauthorizedException())).toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
    expect(mapException(new ForbiddenException())).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    expect(mapException(new MethodNotAllowedException())).toMatchObject({
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
    });
  });

  it('maps unknown 4xx / 5xx HttpExceptions to generic codes', () => {
    expect(mapException(new HttpException('teapot', 418))).toMatchObject({
      status: 418,
      code: 'VALIDATION_FAILED',
      message: 'The request is invalid.',
    });
    expect(
      mapException(new HttpException('gateway detail', 502)),
    ).toMatchObject({
      status: 502,
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong. Try again later.',
    });
  });

  it('maps Prisma connection errors to 503 SERVICE_UNAVAILABLE, but not P2002', () => {
    expect(mapException(prismaError('P1001'))).toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(mapException(prismaError('ECONNREFUSED'))).toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(mapException(prismaError('P2002'))).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
  });

  it('maps any other value to 500 INTERNAL_ERROR', () => {
    expect(mapException(new Error('db password is hunter2'))).toEqual({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong. Try again later.',
    });
    expect(mapException('a string')).toMatchObject({ status: 500 });
    expect(mapException(undefined)).toMatchObject({ status: 500 });
  });
});

describe('AllExceptionsFilter', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    warnSpy = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  it('writes the ApiError body with details, requestId, Retry-After and no-store', () => {
    const { res, body } = run(
      new ApiError(
        429,
        ErrorCode.TOO_MANY_ATTEMPTS,
        'Too many.',
        { attempts: 5 },
        30,
      ),
    );
    expect(res.status).toHaveBeenCalledWith(429);
    expect(body).toEqual({
      statusCode: 429,
      error: {
        code: 'TOO_MANY_ATTEMPTS',
        message: 'Too many.',
        details: { attempts: 5 },
      },
      requestId: 'req-12345678',
    });
    expect(res.headers['Retry-After']).toBe('30');
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.headers['WWW-Authenticate']).toBeUndefined();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('omits details and Retry-After when there are none', () => {
    const { res, body } = run(ApiError.notFound());
    expect(body.error).toEqual({ code: 'NOT_FOUND', message: 'Not found.' });
    expect('details' in body.error).toBe(false);
    expect(res.headers['Retry-After']).toBeUndefined();
  });

  it('sets WWW-Authenticate: Bearer on 401', () => {
    const { res, body } = run(ApiError.unauthenticated());
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.headers['WWW-Authenticate']).toBe('Bearer');
    expect(body.error.code).toBe('UNAUTHENTICATED');
  });

  it('maps ThrottlerException to 429 RATE_LIMITED', () => {
    const { res, body } = run(new ThrottlerException());
    expect(res.status).toHaveBeenCalledWith(429);
    expect(body.error.code).toBe('RATE_LIMITED');
  });

  it('NotFoundException -> 404 NOT_FOUND with statusCode field', () => {
    const { res, body } = run(new NotFoundException('Cannot GET /secret-path'));
    expect(res.status).toHaveBeenCalledWith(404);
    expect(body.statusCode).toBe(404);
    expect(body.error).toEqual({ code: 'NOT_FOUND', message: 'Not found.' });
    expect(JSON.stringify(body)).not.toContain('secret-path');
  });

  it('never echoes JSON syntax error input (e.g. a password)', () => {
    const { body } = run(
      new BadRequestException(
        'Unexpected token in JSON at position 20: {"password":"hunter2-SECRET"',
        {
          cause: new SyntaxError('x'),
        },
      ),
    );
    expect(body.error.code).toBe('INVALID_JSON');
    expect(JSON.stringify(body)).not.toContain('hunter2-SECRET');
  });

  it('unknown Error -> 500 generic body without stack, logged server-side', () => {
    const error = new Error('connection string postgres://u:p@h/db');
    const { res, body } = run(error);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(body).toEqual({
      statusCode: 500,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong. Try again later.',
      },
      requestId: 'req-12345678',
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('postgres://');
    expect(serialized).not.toContain('stack');
    expect(serialized).not.toContain('.ts:');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toContain('Error: connection string');
    expect(errorSpy.mock.calls[0]?.[1]).toBe(error.stack);
  });

  it('logs the error code of an unknown error when it has one, and wraps non-Error values', () => {
    run(
      Object.assign(new TypeError('boom'), {
        code: 'P2002',
        name: 'PrismaClientKnownRequestError',
      }),
    );
    expect(errorSpy.mock.calls[0]?.[0]).toBe(
      'PrismaClientKnownRequestError [P2002]: boom',
    );
    run('plain string thrown');
    expect(errorSpy.mock.calls[1]?.[0]).toBe('Error: plain string thrown');
  });

  it('does not log expected 5xx ApiErrors as errors', () => {
    const { res } = run(ApiError.serviceUnavailable(10));
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.headers['Retry-After']).toBe('10');
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('does not log 4xx errors', () => {
    run(new BadRequestException('x'));
    run(ApiError.forbidden());
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('database unavailable -> 503, one short warn line without stack or message', () => {
    const { res, body } = run(prismaError('P1001'));
    expect(res.status).toHaveBeenCalledWith(503);
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith('Database unavailable (P1001)');
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('secret query');
  });

  it('database init error logs "init" when it has no code', () => {
    run({ name: 'PrismaClientInitializationError' });
    expect(warnSpy).toHaveBeenCalledWith('Database unavailable (init)');
  });

  it('omits requestId when req.id is not a string', () => {
    const { body } = run(ApiError.notFound(), { id: 42 });
    expect('requestId' in body).toBe(false);
  });

  it('does not write when headers were already sent (but still logs)', () => {
    const res = fakeRes(true);
    new AllExceptionsFilter().catch(new Error('late'), host(res));
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
