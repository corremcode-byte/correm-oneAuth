import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiError, ErrorCode } from '../common/errors.js';
import { PoliciesService } from '../policies/policies.service.js';
import {
  APP_PLATFORM_HEADER,
  APP_VERSION_HEADER,
  checkAppVersion,
  isSkippedPath,
} from './app-version.js';

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Global guard (APP_GUARD): answers 426 APP_UPDATE_REQUIRED (standard error
 * shape, details.minVersion) to every app request below the policy minimum.
 * The policy is cached for 30 s by PoliciesService.
 */
@Injectable()
export class AppVersionGuard implements CanActivate {
  constructor(private readonly policies: PoliciesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<Request>();
    const path = req.path ?? req.url ?? '';
    const platform = header(req, APP_PLATFORM_HEADER);
    // Cheap exits first: no policy lookup for browsers and skipped routes.
    if (!platform || isSkippedPath(path)) return true;
    const { minAppVersion } = await this.policies.get();
    const verdict = checkAppVersion({
      path,
      platform,
      version: header(req, APP_VERSION_HEADER),
      minAppVersion,
    });
    if (verdict.kind === 'update_required') {
      throw new ApiError(
        426 /* Upgrade Required (not in HttpStatus) */,
        ErrorCode.APP_UPDATE_REQUIRED,
        'This app version is no longer supported. Update the app.',
        { minVersion: verdict.minVersion },
      );
    }
    return true;
  }
}
