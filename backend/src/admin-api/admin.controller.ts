import { Readable } from 'node:stream';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  AdminOnly,
  CurrentAdminSession,
  RequireReauth,
} from '../admin-session/admin-session.guard.js';
import {
  AdminSessionService,
  type AdminSessionView,
} from '../admin-session/admin-session.service.js';
import { AuditEvent } from '../audit/audit-events.js';
import { decodeCursor, AuditService } from '../audit/audit.service.js';
import {
  type AdminSessionContext,
  type AuthContext,
  CurrentAuth,
} from '../common/auth/auth-context.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  type SecurityPolicies,
  type UpdatePoliciesInput,
  updatePoliciesSchema,
} from '../policies/policy.schema.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import {
  type AdminDevicesQuery,
  adminDevicesQuerySchema,
  adminSessionsQuerySchema,
  type AuditExportQuery,
  auditExportQuerySchema,
  auditQuerySchema,
  type AuditQueryInput,
  forceSignoutSchema,
  inviteUserSchema,
  type InviteUserInput,
  listUsersQuerySchema,
  type ListUsersQuery,
  sessionIdParamSchema,
  userIdParamSchema,
  userStatusSchema,
  type UserStatusAction,
} from './admin.schemas.js';
import {
  type AdminDeviceListItem,
  AdminConsoleService,
  type AdminStats,
  type AppSessionView,
  type AuditConsoleItem,
} from './admin-console.service.js';
import {
  type AdminUserView,
  AdminUsersService,
} from './admin-users.service.js';

function invalidCursor(): ApiError {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    ErrorCode.VALIDATION_FAILED,
    'The request is invalid.',
    [{ field: 'cursor', message: 'invalid cursor' }],
  );
}

/**
 * Superadmin console API (B10 / W1, doc 4.11). Phase 6: only the web admin
 * session (cookie + CSRF + Origin, doc 9.9) is accepted; bearer access tokens
 * no longer work here. Sensitive actions need a fresh push re-approval.
 */
@ApiTags('admin')
@Controller('admin')
@AdminOnly()
@AuthRateLimit('admin')
export class AdminController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly audit: AuditService,
    private readonly console: AdminConsoleService,
    private readonly sessions: AdminSessionService,
  ) {}

  // ----------------------------------------------------------- users ----

  @Post('users/invite')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Invite a user by email' })
  invite(
    @Body(new ZodValidationPipe(inviteUserSchema)) body: InviteUserInput,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<{ user: AdminUserView; inviteExpiresAt: string }> {
    return this.users.invite(auth, body, ctx);
  }

  @Get('users')
  @ApiOperation({ summary: 'List users (filters + cursor pagination)' })
  listUsers(
    @Query(new ZodValidationPipe(listUsersQuerySchema)) query: ListUsersQuery,
  ): Promise<{ items: AdminUserView[]; nextCursor: string | null }> {
    return this.users.list(query);
  }

  @Get('users/:id')
  @ApiOperation({
    summary:
      'User detail: profile, app sessions, admin sessions, recovery codes left',
  })
  async user(
    @Param(new ZodValidationPipe(userIdParamSchema)) params: { id: string },
  ): Promise<{
    user: AdminUserView;
    appSessions: AppSessionView[];
    adminSessions: AdminSessionView[];
    recoveryCodesLeft: number;
  }> {
    const user = await this.users.get(params.id);
    return { user, ...(await this.console.userDetail(params.id)) };
  }

  @Patch('users/:id/status')
  @ApiOperation({
    summary: 'disable (needs re-approval) | enable | unlock a user',
  })
  async changeStatus(
    @Param(new ZodValidationPipe(userIdParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(userStatusSchema))
    body: { action: UserStatusAction },
    @CurrentAuth() auth: AuthContext,
    @CurrentAdminSession() session: AdminSessionContext,
    @Ctx() ctx: RequestContext,
  ): Promise<AdminUserView> {
    if (body.action === 'disable') this.sessions.assertFreshReauth(session);
    const view = await this.users.changeStatus(
      auth,
      params.id,
      body.action,
      ctx,
    );
    if (body.action === 'disable') {
      await this.sessions.revokeAllForUser(params.id, 'user_disabled');
    }
    return view;
  }

  @Post('users/:id/force-signout')
  @HttpCode(HttpStatus.OK)
  @RequireReauth()
  @ApiOperation({
    summary: 'Sign the user out of every phone session and admin session',
  })
  forceSignout(
    @Param(new ZodValidationPipe(userIdParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(forceSignoutSchema)) body: { reason?: string },
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<{ revokedAppSessions: number; revokedAdminSessions: number }> {
    return this.console.forceSignout(auth, params.id, body.reason, ctx);
  }

  // --------------------------------------------------------- devices ----

  @Get('devices')
  @ApiOperation({ summary: 'All devices (filters + cursor pagination)' })
  devices(
    @Query(new ZodValidationPipe(adminDevicesQuerySchema))
    query: AdminDevicesQuery,
  ): Promise<{ items: AdminDeviceListItem[]; nextCursor: string | null }> {
    return this.console.listDevices(query);
  }

  // ----------------------------------------------------------- audit ----

  @Get('audit')
  @ApiOperation({
    summary: 'Search the audit log (filters + cursor pagination)',
  })
  async listAudit(
    @Query(new ZodValidationPipe(auditQuerySchema)) query: AuditQueryInput,
  ): Promise<{ items: AuditConsoleItem[]; nextCursor: string | null }> {
    if (query.cursor && !decodeCursor(query.cursor)) throw invalidCursor();
    const page = await this.audit.list({
      ...(query.eventType ? { eventType: query.eventType } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(query.result ? { result: query.result } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.deviceId ? { deviceId: query.deviceId } : {}),
      ...(query.ip ? { ip: query.ip } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit,
    });
    return {
      items: await this.console.enrichAudit(page.items),
      nextCursor: page.nextCursor,
    };
  }

  @Get('audit/event-types')
  @ApiOperation({ summary: 'Known audit event types (for the filter)' })
  eventTypes(): { eventTypes: string[] } {
    return { eventTypes: [...new Set(Object.values(AuditEvent))].sort() };
  }

  @Get('audit/export.csv')
  @AuthRateLimit('adminExport')
  @ApiProduces('text/csv')
  @ApiOperation({
    summary: `Audit CSV export (same filters, streamed, newest first, capped)`,
  })
  exportAudit(
    @Query(new ZodValidationPipe(auditExportQuerySchema))
    query: AuditExportQuery,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
    @Res() res: Response,
  ): void {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.status(HttpStatus.OK);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="oneauth-audit-${stamp}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Export-Max-Rows', String(this.console.exportMaxRows));
    const stream = Readable.from(
      this.console.exportAudit(query, async (rows, truncated) => {
        await this.audit.record({
          eventType: AuditEvent.ADMIN_AUDIT_EXPORTED,
          result: 'success',
          actorType: 'admin',
          actorId: auth.userId,
          deviceId: auth.deviceId,
          ctx,
          metadata: { rows, truncated, filters: query },
        });
      }),
    );
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  // ----------------------------------------------------------- stats ----

  @Get('stats')
  @ApiOperation({
    summary:
      'Dashboard: users, active devices, approvals / denials today + 30 days, failed logins, pending recovery, alerts',
  })
  stats(): Promise<AdminStats> {
    return this.console.stats();
  }

  // -------------------------------------------------------- policies ----

  @Get('policies')
  @ApiOperation({ summary: 'Current security policies' })
  policies(): Promise<SecurityPolicies> {
    return this.console.getPolicies();
  }

  @Put('policies')
  @RequireReauth()
  @ApiOperation({
    summary: 'Replace the security policies (validated, audited)',
  })
  savePolicies(
    @Body(new ZodValidationPipe(updatePoliciesSchema))
    body: UpdatePoliciesInput,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<SecurityPolicies> {
    return this.console.savePolicies(auth, body, ctx);
  }

  // ---------------------------------------------------- admin sessions ----

  @Get('sessions')
  @ApiOperation({ summary: 'Active admin console sessions' })
  async listSessions(
    @Query(new ZodValidationPipe(adminSessionsQuerySchema))
    query: { userId?: string; includeEnded?: boolean },
    @CurrentAdminSession() current: AdminSessionContext,
  ): Promise<{ sessions: (AdminSessionView & { isCurrent: boolean })[] }> {
    const sessions = await this.sessions.list({
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.includeEnded ? { includeEnded: true } : {}),
    });
    return {
      sessions: sessions.map((s) => ({ ...s, isCurrent: s.id === current.id })),
    };
  }

  @Post('sessions/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End an admin session (use logout for your own)' })
  async revokeSession(
    @Param(new ZodValidationPipe(sessionIdParamSchema)) params: { id: string },
    @CurrentAuth() auth: AuthContext,
    @CurrentAdminSession() current: AdminSessionContext,
    @Ctx() ctx: RequestContext,
  ): Promise<{ revoked: boolean }> {
    if (params.id === current.id) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.CANNOT_MODIFY_SELF,
        'Use "Sign out" to end your own session.',
      );
    }
    return {
      revoked: await this.sessions.revoke(params.id, 'admin_revoked', {
        userId: auth.userId,
        ctx,
      }),
    };
  }
}
