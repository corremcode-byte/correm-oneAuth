import type { ExecutionContext } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuditService } from '../audit/audit.service.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { PoliciesService } from '../policies/policies.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AttestationGateGuard } from './attestation-gate.guard.js';

const DEVICE_ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const OTHER_ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
const USER_ID = '0193a1b2-0000-7000-8000-000000000001';

function setup(mode: 'off' | 'monitor' | 'enforce', status: string | null) {
  const findUnique = vi.fn(() =>
    Promise.resolve(status === null ? null : { attestationStatus: status, userId: USER_ID }),
  );
  const record = vi.fn(() => Promise.resolve(undefined));
  const guard = new AttestationGateGuard(
    { device: { findUnique } } as unknown as PrismaService,
    { get: vi.fn(() => Promise.resolve({ attestationMode: mode })) } as unknown as PoliciesService,
    { record } as unknown as AuditService,
  );
  return { guard, findUnique, record };
}

function ctx(req: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ method: 'POST', path: '/x', headers: {}, params: {}, ...req }) }),
  } as unknown as ExecutionContext;
}

describe('AttestationGateGuard', () => {
  it.each(['off', 'monitor'] as const)('%s mode: a failed device is never blocked', async (mode) => {
    const { guard, findUnique } = setup(mode, 'failed');
    await expect(guard.canActivate(ctx({ auth: { deviceId: DEVICE_ID } }))).resolves.toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each(['passed', 'unverified', 'not_checked'])('enforce mode: %s device is allowed', async (status) => {
    const { guard, record } = setup('enforce', status);
    await expect(guard.canActivate(ctx({ auth: { deviceId: DEVICE_ID } }))).resolves.toBe(true);
    expect(record).not.toHaveBeenCalled();
  });

  it('enforce mode: a failed device gets 403 ATTESTATION_FAILED and an audit event', async () => {
    const { guard, record } = setup('enforce', 'failed');
    const error = await guard
      .canActivate(ctx({ signedDevice: { id: DEVICE_ID, userId: USER_ID }, path: '/backups', method: 'PUT' }))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).getStatus()).toBe(403);
    expect((error as ApiError).code).toBe(ErrorCode.ATTESTATION_FAILED);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.DEVICE_INTEGRITY_BLOCKED,
        result: 'denied',
        deviceId: DEVICE_ID,
        actorId: USER_ID,
        metadata: expect.objectContaining({ method: 'PUT', path: '/backups' }),
      }),
    );
  });

  it('enforce mode: removing THIS device is allowed, removing another is blocked', async () => {
    const self = setup('enforce', 'failed');
    await expect(
      self.guard.canActivate(ctx({ method: 'DELETE', params: { id: DEVICE_ID }, auth: { deviceId: DEVICE_ID } })),
    ).resolves.toBe(true);
    const other = setup('enforce', 'failed');
    await expect(
      other.guard.canActivate(ctx({ method: 'DELETE', params: { id: OTHER_ID }, auth: { deviceId: DEVICE_ID } })),
    ).rejects.toMatchObject({ code: ErrorCode.ATTESTATION_FAILED });
  });

  it('no device on the request (other guards decide) and unknown device: allowed', async () => {
    const { guard } = setup('enforce', null);
    await expect(guard.canActivate(ctx({}))).resolves.toBe(true);
    await expect(guard.canActivate(ctx({ auth: { deviceId: DEVICE_ID } }))).resolves.toBe(true);
  });
});
