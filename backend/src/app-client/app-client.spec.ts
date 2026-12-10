import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { Env } from '../config/env.schema.js';
import { DEFAULT_POLICIES } from '../policies/policy.schema.js';
import { AppConfigController } from './app-config.controller.js';
import { checkAppVersion, isSkippedPath } from './app-version.js';
import { AppVersionGuard } from './app-version.guard.js';

const MIN = { android: '1.2.0', ios: '1.3.0' };

describe('checkAppVersion', () => {
  const check = (
    platform: string | undefined,
    version: string | undefined,
    path = '/me',
  ) => checkAppVersion({ path, platform, version, minAppVersion: MIN });

  it('lets current and newer app versions through', () => {
    expect(check('android', '1.2.0')).toEqual({ kind: 'ok' });
    expect(check('ios', '2.0.0')).toEqual({ kind: 'ok' });
    expect(check(' Android ', '1.10.0')).toEqual({ kind: 'ok' });
  });

  it('requires an update below the minimum, with a missing or an invalid version', () => {
    expect(check('android', '1.1.9')).toEqual({
      kind: 'update_required',
      minVersion: '1.2.0',
    });
    expect(check('ios', '1.2.99')).toEqual({
      kind: 'update_required',
      minVersion: '1.3.0',
    });
    expect(check('ios', undefined)).toEqual({
      kind: 'update_required',
      minVersion: '1.3.0',
    });
    expect(check('android', 'latest')).toEqual({
      kind: 'update_required',
      minVersion: '1.2.0',
    });
    expect(check('android', '1.2')).toEqual({
      kind: 'update_required',
      minVersion: '1.2.0',
    });
  });

  it('skips requests that are not from the app (no / other platform header)', () => {
    expect(check(undefined, undefined)).toEqual({ kind: 'skip' });
    expect(check('web', '0.0.1')).toEqual({ kind: 'skip' });
  });

  it.each([
    '/health/live',
    '/.well-known/jwks.json',
    '/app/config',
    '/admin/stats',
    '/admin',
    '/auth/recovery/cancel',
    '/auth/recovery/cancel.js',
    '/docs',
    '/docs-json',
  ])('never blocks %s', (path) => {
    expect(isSkippedPath(path)).toBe(true);
    expect(check('android', '0.0.1', path)).toEqual({ kind: 'skip' });
  });

  it.each([
    '/auth/login',
    '/devices',
    '/challenges/pending',
    '/administrators',
    '/healthy',
  ])('checks %s', (path) => {
    expect(isSkippedPath(path)).toBe(false);
  });
});

describe('AppVersionGuard', () => {
  function context(
    path: string,
    headers: Record<string, string>,
    type = 'http',
  ): ExecutionContext {
    return {
      getType: () => type,
      switchToHttp: () => ({ getRequest: () => ({ path, headers }) }),
    } as unknown as ExecutionContext;
  }
  const policies = {
    get: vi.fn().mockResolvedValue({ ...DEFAULT_POLICIES, minAppVersion: MIN }),
  };
  const guard = new AppVersionGuard(policies as never);

  beforeEach(() => policies.get.mockClear());

  it('throws 426 APP_UPDATE_REQUIRED with details.minVersion for an outdated app', async () => {
    const error = await guard
      .canActivate(
        context('/me', {
          'x-app-platform': 'android',
          'x-app-version': '1.0.0',
        }),
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: ErrorCode.APP_UPDATE_REQUIRED,
      details: { minVersion: '1.2.0' },
    });
    expect((error as ApiError).getStatus()).toBe(426);
  });

  it('allows current apps, browsers and skipped routes (no policy lookup for them)', async () => {
    await expect(
      guard.canActivate(
        context('/me', { 'x-app-platform': 'ios', 'x-app-version': '1.3.0' }),
      ),
    ).resolves.toBe(true);
    policies.get.mockClear();
    await expect(guard.canActivate(context('/me', {}))).resolves.toBe(true);
    await expect(
      guard.canActivate(
        context('/health/live', {
          'x-app-platform': 'ios',
          'x-app-version': '0.0.1',
        }),
      ),
    ).resolves.toBe(true);
    await expect(guard.canActivate(context('/me', {}, 'rpc'))).resolves.toBe(
      true,
    );
    expect(policies.get).not.toHaveBeenCalled();
  });
});

describe('AppConfigController', () => {
  const config = (values: Partial<Env>) =>
    ({ get: (key: keyof Env) => values[key] }) as unknown as ConfigService<
      Env,
      true
    >;
  const policies = {
    get: vi
      .fn()
      .mockResolvedValue({
        ...DEFAULT_POLICIES,
        minAppVersion: MIN,
        attestationMode: 'monitor',
      }),
  };

  it('returns the minimum versions, the attestation mode and the pinning switch + pins', async () => {
    const pins = ['A'.repeat(43) + '=', 'B'.repeat(43) + '='];
    const controller = new AppConfigController(
      policies as never,
      config({ CERT_PINNING_ENFORCE: true, CERT_PINNING_SPKI_SHA256: pins }),
    );
    await expect(controller.get()).resolves.toEqual({
      minAppVersion: MIN,
      attestation: { mode: 'monitor' },
      certificatePinning: { enforce: true, pins },
    });
  });

  it('defaults to pinning off with no pins', async () => {
    const controller = new AppConfigController(
      policies as never,
      config({ CERT_PINNING_ENFORCE: false, CERT_PINNING_SPKI_SHA256: [] }),
    );
    expect((await controller.get()).certificatePinning).toEqual({
      enforce: false,
      pins: [],
    });
  });
});
