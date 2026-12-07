import type { Response } from 'express';
import { HealthController } from './health.controller.js';
import type { HealthReport, HealthService } from './health.service.js';

function report(status: HealthReport['status']): HealthReport {
  return {
    status,
    checks: {
      database: { status: 'up', latencyMs: 1 },
      redis:
        status === 'ok'
          ? { status: 'up', latencyMs: 1 }
          : { status: 'down', latencyMs: 2000, error: 'timeout' },
    },
    uptimeSeconds: 5,
    timestamp: new Date().toISOString(),
  };
}

function setup(status: HealthReport['status']) {
  const service = {
    check: vi.fn().mockResolvedValue(report(status)),
  } as unknown as HealthService;
  const res = { status: vi.fn() } as unknown as Response;
  return { controller: new HealthController(service), res };
}

describe('HealthController', () => {
  it('returns 200 with the report when healthy', async () => {
    const { controller, res } = setup('ok');
    const body = await controller.readiness(res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(body.status).toBe('ok');
  });

  it('returns 503 when a dependency is down', async () => {
    const { controller, res } = setup('error');
    const body = await controller.readiness(res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(body.checks.redis.status).toBe('down');
  });

  it('liveness never touches dependencies', () => {
    const { controller } = setup('error');
    expect(controller.liveness()).toEqual({ status: 'ok' });
  });
});
