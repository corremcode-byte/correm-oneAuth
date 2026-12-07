import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  decodeCursor,
  type AuditListItem,
  AuditService,
} from '../audit/audit.service.js';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { RequireRoles } from '../common/auth/roles.guard.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import {
  auditQuerySchema,
  type AuditQueryInput,
  inviteUserSchema,
  type InviteUserInput,
  listUsersQuerySchema,
  type ListUsersQuery,
  userIdParamSchema,
  userStatusSchema,
  type UserStatusAction,
} from './admin.schemas.js';
import {
  type AdminUserView,
  AdminUsersService,
} from './admin-users.service.js';

/**
 * Superadmin-only API (B10, minimal for Phase 1). Uses bearer access tokens
 * for now; Phase 6 moves the web admin to server-side sessions + push approval
 * (doc 9.9).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
@RequireRoles('superadmin')
@AuthRateLimit('admin')
export class AdminController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly audit: AuditService,
  ) {}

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

  @Patch('users/:id/status')
  @ApiOperation({ summary: 'disable | enable | unlock a user' })
  changeStatus(
    @Param(new ZodValidationPipe(userIdParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(userStatusSchema))
    body: { action: UserStatusAction },
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<AdminUserView> {
    return this.users.changeStatus(auth, params.id, body.action, ctx);
  }

  @Get('audit')
  @ApiOperation({
    summary: 'Search the audit log (filters + cursor pagination)',
  })
  async listAudit(
    @Query(new ZodValidationPipe(auditQuerySchema)) query: AuditQueryInput,
  ): Promise<{ items: AuditListItem[]; nextCursor: string | null }> {
    if (query.cursor && !decodeCursor(query.cursor)) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.VALIDATION_FAILED,
        'The request is invalid.',
        [{ field: 'cursor', message: 'invalid cursor' }],
      );
    }
    return this.audit.list({
      ...(query.eventType ? { eventType: query.eventType } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(query.result ? { result: query.result } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit,
    });
  }
}
