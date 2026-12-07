import { Controller, Get, Header, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { HealthService, type HealthReport } from './health.service.js';

// Health probes are never rate limited (load balancers poll them often).
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /**
   * Readiness: checks PostgreSQL + Valkey/Redis.
   * 200 when everything is up, 503 when any dependency is down.
   */
  @Get()
  @Header('Cache-Control', 'no-store')
  async readiness(
    @Res({ passthrough: true }) res: Response,
  ): Promise<HealthReport> {
    const report = await this.health.check();
    res.status(report.status === 'ok' ? 200 : 503);
    return report;
  }

  /** Liveness: the process is running. No dependency calls, never throttled. */
  @Get('live')
  @SkipThrottle()
  @Header('Cache-Control', 'no-store')
  liveness(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
