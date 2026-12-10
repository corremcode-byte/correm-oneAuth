import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AdminConsoleService } from '../src/admin-api/admin-console.service.js';
import { AuditEvent } from '../src/audit/audit-events.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  createTestApp,
  createUser,
  flushRedis,
  lastOtpCode,
  registerDevice,
  resetState,
  setPolicy,
  STRONG_PASSWORD,
  uniqueEmail,
} from './support/e2e-helpers.js';
import {
  androidAttestationChain,
  keyDescription,
  makeCaChain,
} from './support/test-pki.js';
import { keyAttestationChallenge } from '../src/attestation/integrity-messages.js';
import { newDeviceKey } from './support/e2e-helpers.js';

/**
 * Phase 7 security hardening against real PostgreSQL + Valkey: mobile
 * bootstrap config, force update on every app request, attestation verdicts
 * in monitor mode, credential-stuffing lock + risk alert, API headers.
 */
describe('Phase 7 hardening (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetState(app);
    await setPolicy(app, {});
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await flushRedis(app);
    await setPolicy(app, {
      minAppVersion: { android: '0.0.0', ios: '0.0.0' },
      attestationMode: 'off',
      riskPolicy: {},
    });
  });

  describe('GET /app/config', () => {
    it('returns min versions, attestation mode and pinning (off, no pins by default), cacheable', async () => {
      await setPolicy(app, {
        minAppVersion: { android: '1.4.0', ios: '1.5.0' },
        attestationMode: 'monitor',
      });
      const res = await request(server()).get('/app/config').expect(200);
      expect(res.body).toEqual({
        minAppVersion: { android: '1.4.0', ios: '1.5.0' },
        attestation: { mode: 'monitor' },
        certificatePinning: { enforce: false, pins: [] },
      });
      expect(res.headers['cache-control']).toBe('public, max-age=300');
    });

    it('stays readable for an outdated app (so it can show the update screen)', async () => {
      await setPolicy(app, {
        minAppVersion: { android: '9.0.0', ios: '9.0.0' },
      });
      await request(server())
        .get('/app/config')
        .set('X-App-Platform', 'android')
        .set('X-App-Version', '1.0.0')
        .expect(200);
    });
  });

  describe('force update (every app request)', () => {
    beforeEach(async () => {
      await setPolicy(app, {
        minAppVersion: { android: '2.0.0', ios: '3.0.0' },
      });
    });

    it('426 APP_UPDATE_REQUIRED (standard error shape) for an outdated or missing version', async () => {
      for (const version of ['1.9.9', undefined, 'not-semver']) {
        const req = request(server())
          .post('/auth/login')
          .set('X-App-Platform', 'android');
        if (version) void req.set('X-App-Version', version);
        const res = await req
          .send({ email: 'x@example.com', password: 'whatever-password' })
          .expect(426);
        expect(res.body).toMatchObject({
          statusCode: 426,
          error: {
            code: 'APP_UPDATE_REQUIRED',
            details: { minVersion: '2.0.0' },
          },
          requestId: expect.any(String),
        });
      }
      const ios = await request(server())
        .get('/me')
        .set('X-App-Platform', 'ios')
        .set('X-App-Version', '2.9.0')
        .expect(426);
      expect(ios.body.error.details).toEqual({ minVersion: '3.0.0' });
    });

    it('lets a current app through (next layer answers), and never blocks browsers / probes', async () => {
      await request(server())
        .get('/me')
        .set('X-App-Platform', 'android')
        .set('X-App-Version', '2.0.0')
        .expect(401);
      await request(server()).get('/me').expect(401);
      for (const path of ['/health/live', '/.well-known/jwks.json']) {
        await request(server())
          .get(path)
          .set('X-App-Platform', 'android')
          .set('X-App-Version', '0.0.1')
          .expect(200);
      }
    });
  });

  describe('attestation (monitor mode)', () => {
    async function ticketFor(email: string) {
      const login = await request(server())
        .post('/auth/login')
        .send({ email, password: STRONG_PASSWORD })
        .expect(200);
      const code = await lastOtpCode(app, email);
      const verified = await request(server())
        .post('/auth/verify-otp')
        .send({ otpId: login.body.otpId, code })
        .expect(200);
      return verified.body as { registrationTicket: string; nonce: string };
    }

    it('accepts the new evidence fields, never blocks, returns + stores + audits the verdict', async () => {
      await setPolicy(app, { attestationMode: 'monitor' });
      const user = await createUser(app, { email: uniqueEmail('attest') });
      const ticket = await ticketFor(user.email);
      const key = newDeviceKey();
      // A synthetic chain: well formed and bound to the nonce, but NOT anchored
      // in Google's pinned roots -> failed (monitor still registers).
      const chain = androidAttestationChain({
        chain: makeCaChain(),
        deviceKey: {
          privateKey: key.privateKey,
          publicKey: key.privateKey,
          spki: Buffer.from(key.spki, 'base64'),
        },
        description: keyDescription({
          challenge: keyAttestationChallenge(ticket.nonce),
        }),
      });
      const res = await registerDevice(
        app,
        ticket,
        { keyHardwareLevel: 'tee', keyAttestationChain: chain },
        key,
      );
      expect(res.status).toBe(201);
      expect(res.body.device.attestationStatus).toBe('failed');
      const row = await prisma.device.findUniqueOrThrow({
        where: { id: res.body.device.id },
      });
      expect(row.attestationStatus).toBe('failed');
      expect(row.appAttestPublicKey).toBeNull();
      const audit = await prisma.auditLog.findFirst({
        where: {
          eventType: AuditEvent.DEVICE_ATTESTATION_CHECKED,
          actorId: user.id,
        },
      });
      expect(audit?.result).toBe('failure');
      expect(audit?.metadata).toMatchObject({
        mode: 'monitor',
        outcome: 'failed',
        reasons: expect.arrayContaining([
          'play_integrity_not_configured',
          'key_attestation:untrusted_root',
        ]),
      });
    });

    it('enforce blocks an unverifiable device (403 ATTESTATION_FAILED)', async () => {
      await setPolicy(app, { attestationMode: 'enforce' });
      const user = await createUser(app, { email: uniqueEmail('enforce') });
      const ticket = await ticketFor(user.email);
      const res = await registerDevice(app, ticket);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ATTESTATION_FAILED');
    });

    it('rejects malformed evidence with 400', async () => {
      const user = await createUser(app, { email: uniqueEmail('bad') });
      const ticket = await ticketFor(user.email);
      const res = await registerDevice(app, ticket, {
        keyAttestationChain: [],
      });
      expect(res.status).toBe(400);
    });
  });

  describe('credential stuffing', () => {
    it('locks the IP after failures on many accounts, audits + alerts (dashboard)', async () => {
      await setPolicy(app, {
        riskPolicy: { stuffingAccountsPerIp: 3, alertEmailEnabled: false },
      });
      const started = new Date();
      for (let i = 0; i < 3; i += 1) {
        await request(server())
          .post('/auth/login')
          .send({
            email: uniqueEmail(`stuff${i}`),
            password: 'wrong-password-123',
          })
          .expect(401);
      }
      // Even the right password of a real account is refused from this IP now.
      const user = await createUser(app, { email: uniqueEmail('victim') });
      const blocked = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: STRONG_PASSWORD })
        .expect(429);
      expect(blocked.body.error.code).toBe('TOO_MANY_ATTEMPTS');
      expect(blocked.headers['retry-after']).toBeDefined();

      const alert = await prisma.auditLog.findFirst({
        where: {
          eventType: AuditEvent.RISK_ALERT,
          occurredAt: { gte: started },
        },
      });
      expect(alert?.metadata).toMatchObject({
        rule: 'credential_stuffing',
        scope: 'ip',
        accounts: 3,
      });
      expect(
        await prisma.auditLog.count({
          where: {
            eventType: AuditEvent.RISK_LOCK_APPLIED,
            occurredAt: { gte: started },
          },
        }),
      ).toBe(1);
      const stats = await app.get(AdminConsoleService).stats(new Date());
      expect(stats.alerts).toContainEqual(
        expect.objectContaining({ kind: 'risk', rule: 'credential_stuffing' }),
      );
    });

    it('does nothing while the risk rules are disabled', async () => {
      await setPolicy(app, {
        riskPolicy: { enabled: false, stuffingAccountsPerIp: 3 },
      });
      for (let i = 0; i < 4; i += 1) {
        await request(server())
          .post('/auth/login')
          .send({
            email: uniqueEmail(`off${i}`),
            password: 'wrong-password-123',
          })
          .expect(401);
      }
    });
  });

  it('JSON API responses: deny-all CSP, HSTS, no-referrer, no-store', async () => {
    const res = await request(server()).get('/me').expect(401);
    expect(res.headers['content-security-policy']).toContain(
      "default-src 'none'",
    );
    expect(res.headers['strict-transport-security']).toContain(
      'max-age=31536000',
    );
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
