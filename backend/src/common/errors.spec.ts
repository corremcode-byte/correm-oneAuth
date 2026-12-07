import { HttpException, HttpStatus } from '@nestjs/common';
import { ApiError, ErrorCode } from './errors.js';

describe('ApiError', () => {
  it('is an HttpException carrying status, code, message and details', () => {
    const error = new ApiError(
      HttpStatus.CONFLICT,
      ErrorCode.USER_EXISTS,
      'Exists.',
      { field: 'email' },
    );
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(409);
    expect(error.code).toBe('USER_EXISTS');
    expect(error.message).toBe('Exists.');
    expect(error.details).toEqual({ field: 'email' });
    expect(error.getResponse()).toEqual({
      code: 'USER_EXISTS',
      message: 'Exists.',
      details: { field: 'email' },
    });
  });

  it('invalidCredentials is a generic 401 (no user enumeration)', () => {
    const error = ApiError.invalidCredentials();
    expect(error.getStatus()).toBe(401);
    expect(error.code).toBe(ErrorCode.INVALID_CREDENTIALS);
    expect(error.message).toBe('Email or password is incorrect.');
  });

  it('unauthenticated has a default and a custom message', () => {
    expect(ApiError.unauthenticated().message).toBe('Authentication required.');
    expect(ApiError.unauthenticated('Session gone.').message).toBe(
      'Session gone.',
    );
    expect(ApiError.unauthenticated().getStatus()).toBe(401);
  });

  it('forbidden is 403 FORBIDDEN', () => {
    const error = ApiError.forbidden();
    expect(error.getStatus()).toBe(403);
    expect(error.code).toBe(ErrorCode.FORBIDDEN);
  });

  it('invalidGrant is 401 INVALID_GRANT', () => {
    expect(ApiError.invalidGrant().code).toBe('INVALID_GRANT');
    expect(ApiError.invalidGrant().getStatus()).toBe(401);
  });

  it('tooManyAttempts / rateLimited round Retry-After up and never below 1 second', () => {
    expect(ApiError.tooManyAttempts(12.2).retryAfterSeconds).toBe(13);
    expect(ApiError.tooManyAttempts(0).retryAfterSeconds).toBe(1);
    expect(ApiError.tooManyAttempts(5).getStatus()).toBe(429);
    expect(ApiError.tooManyAttempts(5).code).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
    expect(ApiError.rateLimited(0.1).retryAfterSeconds).toBe(1);
    expect(ApiError.rateLimited(-5).retryAfterSeconds).toBe(1);
    expect(ApiError.rateLimited(30).code).toBe(ErrorCode.RATE_LIMITED);
  });

  it('tokenInvalid / otpInvalid are 400 with generic messages', () => {
    expect(ApiError.tokenInvalid().getStatus()).toBe(400);
    expect(ApiError.tokenInvalid().code).toBe(ErrorCode.TOKEN_INVALID);
    expect(ApiError.otpInvalid().getStatus()).toBe(400);
    expect(ApiError.otpInvalid().code).toBe(ErrorCode.OTP_INVALID);
  });

  it('notFound is 404 with an optional message', () => {
    expect(ApiError.notFound().message).toBe('Not found.');
    expect(ApiError.notFound('No such user.').message).toBe('No such user.');
    expect(ApiError.notFound().getStatus()).toBe(404);
  });

  it('serviceUnavailable is 503 with a default Retry-After of 5 seconds', () => {
    expect(ApiError.serviceUnavailable().getStatus()).toBe(503);
    expect(ApiError.serviceUnavailable().retryAfterSeconds).toBe(5);
    expect(ApiError.serviceUnavailable(30).retryAfterSeconds).toBe(30);
    expect(ApiError.serviceUnavailable().code).toBe(
      ErrorCode.SERVICE_UNAVAILABLE,
    );
  });

  it('every ErrorCode value equals its key', () => {
    for (const [key, value] of Object.entries(ErrorCode))
      expect(value).toBe(key);
  });
});
