import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ApiError, type ApiErrorBody, ErrorCode } from './errors.js';

const STATUS_CODES: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.VALIDATION_FAILED,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.METHOD_NOT_ALLOWED]: ErrorCode.METHOD_NOT_ALLOWED,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  [HttpStatus.SERVICE_UNAVAILABLE]: ErrorCode.SERVICE_UNAVAILABLE,
};

const SAFE_MESSAGES: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.VALIDATION_FAILED]: 'The request is invalid.',
  [ErrorCode.INVALID_JSON]: 'The request body is not valid JSON.',
  [ErrorCode.UNAUTHENTICATED]: 'Authentication required.',
  [ErrorCode.FORBIDDEN]: 'You do not have permission for this action.',
  [ErrorCode.NOT_FOUND]: 'Not found.',
  [ErrorCode.METHOD_NOT_ALLOWED]: 'Method not allowed.',
  [ErrorCode.CONFLICT]: 'Conflict.',
  [ErrorCode.PAYLOAD_TOO_LARGE]: 'The request body is too large.',
  [ErrorCode.UNSUPPORTED_MEDIA_TYPE]: 'Unsupported content type.',
  [ErrorCode.RATE_LIMITED]: 'Too many requests. Slow down and try again later.',
  [ErrorCode.SERVICE_UNAVAILABLE]:
    'Service temporarily unavailable. Try again shortly.',
  [ErrorCode.INTERNAL_ERROR]: 'Something went wrong. Try again later.',
};

interface MappedError {
  status: number;
  code: ErrorCode;
  message: string;
  details?: unknown;
  retryAfterSeconds?: number;
}

/** Prisma error codes meaning the database is unreachable / overloaded (not a bug). */
const DB_UNAVAILABLE_CODES = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  // driver-adapter errors surface the socket error code
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/** Duck-typed so common/ does not depend on the generated Prisma client. */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  if (name === 'PrismaClientInitializationError') return true;
  return (
    name === 'PrismaClientKnownRequestError' &&
    typeof code === 'string' &&
    DB_UNAVAILABLE_CODES.has(code)
  );
}

/** Errors thrown by body-parser (they carry `type` and `status`). */
function isBodyParserError(
  error: unknown,
): error is { type: string; status: number } {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { type?: unknown }).type === 'string' &&
    typeof (error as { status?: unknown }).status === 'number'
  );
}

export function mapException(exception: unknown): MappedError {
  if (exception instanceof ApiError) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: exception.message,
      details: exception.details,
      retryAfterSeconds: exception.retryAfterSeconds,
    };
  }

  if (exception instanceof ThrottlerException) {
    return {
      status: HttpStatus.TOO_MANY_REQUESTS,
      code: ErrorCode.RATE_LIMITED,
      message: SAFE_MESSAGES[ErrorCode.RATE_LIMITED] as string,
    };
  }

  if (isDatabaseUnavailable(exception)) {
    return {
      status: 503,
      code: ErrorCode.SERVICE_UNAVAILABLE,
      message: SAFE_MESSAGES.SERVICE_UNAVAILABLE as string,
    };
  }

  if (isBodyParserError(exception)) {
    if (exception.type === 'entity.too.large') {
      return {
        status: 413,
        code: ErrorCode.PAYLOAD_TOO_LARGE,
        message: SAFE_MESSAGES.PAYLOAD_TOO_LARGE as string,
      };
    }
    if (exception.type === 'entity.parse.failed') {
      return {
        status: 400,
        code: ErrorCode.INVALID_JSON,
        message: SAFE_MESSAGES.INVALID_JSON as string,
      };
    }
    if (
      exception.status === 415 ||
      exception.type === 'charset.unsupported' ||
      exception.type === 'encoding.unsupported'
    ) {
      return {
        status: 415,
        code: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
        message: SAFE_MESSAGES.UNSUPPORTED_MEDIA_TYPE as string,
      };
    }
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    // Nest maps a body-parser SyntaxError to a plain BadRequestException whose
    // message can contain part of the body (e.g. a password): never echo it.
    const cause = (exception as { cause?: unknown }).cause;
    const looksLikeJson =
      status === 400 &&
      (cause instanceof SyntaxError || /JSON/i.test(exception.message));
    const code = looksLikeJson
      ? ErrorCode.INVALID_JSON
      : (STATUS_CODES[status] ??
        (status >= 500
          ? ErrorCode.INTERNAL_ERROR
          : ErrorCode.VALIDATION_FAILED));
    return {
      status,
      code,
      message:
        SAFE_MESSAGES[code] ??
        (status >= 500
          ? (SAFE_MESSAGES.INTERNAL_ERROR as string)
          : 'The request failed.'),
    };
  }

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: ErrorCode.INTERNAL_ERROR,
    message: SAFE_MESSAGES.INTERNAL_ERROR as string,
  };
}

/**
 * Single error format for the whole API:
 *   { statusCode, error: { code, message, details? }, requestId }
 * Never returns stack traces or internal messages. Unexpected errors are
 * logged server-side (name + message + stack; request bodies are never logged).
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request & { id?: unknown }>();
    const mapped = mapException(exception);

    if (isDatabaseUnavailable(exception)) {
      // Expected during an outage: one short line, no stack (Prisma messages
      // can include query details).
      const code = (exception as { code?: unknown }).code;
      this.logger.warn(
        `Database unavailable (${typeof code === 'string' ? code : 'init'})`,
      );
    } else if (mapped.status >= 500 && !(exception instanceof ApiError)) {
      const error =
        exception instanceof Error ? exception : new Error(String(exception));
      const code = (exception as { code?: unknown }).code;
      this.logger.error(
        `${error.name}${typeof code === 'string' ? ` [${code}]` : ''}: ${error.message}`,
        error.stack,
      );
    }

    if (res.headersSent) return;

    if (mapped.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', String(mapped.retryAfterSeconds));
    }
    if (mapped.status === 401) {
      res.setHeader('WWW-Authenticate', 'Bearer');
    }
    res.setHeader('Cache-Control', 'no-store');

    const body: ApiErrorBody = {
      statusCode: mapped.status,
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.details !== undefined ? { details: mapped.details } : {}),
      },
      ...(typeof req.id === 'string' ? { requestId: req.id } : {}),
    };
    res.status(mapped.status).json(body);
  }
}
