import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { isIP } from 'node:net';
import type { Request } from 'express';

/** Who/where a request came from - passed to services for audit and limits. */
export interface RequestContext {
  /** Client IP (respects TRUST_PROXY_HOPS); null if not a valid IP. */
  ip: string | null;
  requestId: string | null;
  userAgent: string | null;
}

export function requestContextFrom(req: Request): RequestContext {
  const rawIp = req.ip ?? null;
  const ip = rawIp && isIP(rawIp) ? rawIp : null;
  // nestjs-pino stores the request id on req.id (set from X-Request-Id or generated).
  const id = (req as Request & { id?: unknown }).id;
  const userAgent = req.headers['user-agent'];
  return {
    ip,
    requestId: typeof id === 'string' ? id : null,
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 256) : null,
  };
}

/** Controller parameter: `@Ctx() ctx: RequestContext`. */
export const Ctx = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestContext =>
    requestContextFrom(context.switchToHttp().getRequest<Request>()),
);
