import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { X509Certificate, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AttestationStatusList, serialKey } from '../src/attestation/attestation-status-list.js';
import { keyAttestationChallenge } from '../src/attestation/integrity-messages.js';
import { PlatformAttestationCore } from '../src/attestation/platform-attestation.verifier.js';
import { AuditEvent } from '../src/audit/audit-events.js';
import { validateEnv } from '../src/config/env.schema.js';
import { ATTESTATION_VERIFIER } from '../src/devices/attestation.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  ALLOWED_ORIGIN,
  approveChallenge,
  bearer,
  createTestApp,
  createUser,
  flushRedis,
  lastOtpCode,
  newDeviceKey,
  refreshRequest,
  registerDevice,
  resetState,
  setPolicy,
  signedHeaders,
  signInFirstDevice,
  type SignedInDevice,
  STRONG_PASSWORD,
  uniqueEmail,
  waitForRedisReady,
} from './support/e2e-helpers.js';
import {
  androidAttestationChain,
  appAssertion,
  keyDescription,
  makeCaChain,
  newKey,
  type TestChain,
} from './support/test-pki.js';
import { signedRequestMessage } from '../src/devices/public-key.js';

/**
 * Final phase (real PostgreSQL + Valkey):
 *  1. enforce mode blocks the sensitive actions of a device whose stored
 *     attestation result is `failed` (registered earlier in monitor mode);
 *  2. optional App Attest assertion header on device-signed requests;
 *  3. Android key-attestation revocation status list (fake local server).
 */
const TEAM = 'ABCDE12345';
const BUNDLE = 'com.correm.oneauth';

async function ticketFor(app: NestExpressApplication, email: string) {
  const server = app.getHttpServer();
  const login = await request(server).post('/auth/login').send({ email, password: STRONG_PASSWORD }).expect(200);
  const code = await lastOtpCode(app, email);
  const verified = await request(server).post('/auth/verify-otp').send({ otpId: login.body.otpId, code }).expect(200);
  return verified.body as { registrationTicket: string; nonce: string };
}

/** A real registration whose key attestation chain is not anchored in Google's roots -> `failed`. */
async function registerFailedDevice(app: NestExpressApplication, email: string): Promise<SignedInDevice> {
  const ticket = await ticketFor(app, email);
  const key = newDeviceKey();
  const chain = androidAttestationChain({
    chain: makeCaChain(),
    deviceKey: { privateKey: key.privateKey, publicKey: key.privateKey, spki: Buffer.from(key.spki, 'base64') },
    description: keyDescription({ challenge: keyAttestationChallenge(ticket.nonce) }),
  });
  const res = await registerDevice(app, ticket, { keyHardwareLevel: 'tee', keyAttestationChain: chain }, key);
  expect(res.status).toBe(201);
  expect(res.body.device.attestationStatus).toBe('failed');
  return {
    email,
    deviceId: res.body.device.id,
    key,
    accessToken: res.body.tokens.accessToken,
    refreshToken: res.body.tokens.refreshToken,
  };
}

describe('Final phase: enforce mode vs devices that already failed attestation (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetState(app);
    await setPolicy(app, { maxDevices: 5 });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await flushRedis(app);
  });

  it('monitor registers; enforce then refuses approvals, backups, recovery codes, removing others; monitor again works', async () => {
    await setPolicy(app, { attestationMode: 'monitor' });
    const user = await createUser(app, { email: uniqueEmail('failed-dev') });
    const phone = await registerFailedDevice(app, user.email);
    // A second (healthy) device of the same user, to try removing it (a
    // second phone normally needs the first one's approval: create the row).
    const otherId = (
      await prisma.device.create({
        data: {
          userId: user.id,
          publicKey: newDeviceKey().spki,
          platform: 'android',
          keyHardwareLevel: 'tee',
          attestationStatus: 'passed',
        },
      })
    ).id;

    // Monitor: sensitive calls work.
    await request(server()).get('/backups').set(bearer(phone.accessToken)).expect(200);

    await setPolicy(app, { attestationMode: 'enforce' });
    const expect403 = (res: request.Response) => {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ATTESTATION_FAILED');
    };
    expect403(await request(server()).get('/backups').set(bearer(phone.accessToken)));
    expect403(
      await request(server())
        .get('/backups/latest')
        .set(bearer(phone.accessToken))
        .set(signedHeaders(phone.key, phone.deviceId, 'GET', '/backups/latest')),
    );
    expect403(
      await request(server())
        .delete('/backups')
        .set(bearer(phone.accessToken))
        .set(signedHeaders(phone.key, phone.deviceId, 'DELETE', '/backups')),
    );
    expect403(
      await request(server())
        .post('/me/recovery-codes')
        .set(bearer(phone.accessToken))
        .set(signedHeaders(phone.key, phone.deviceId, 'POST', '/me/recovery-codes')),
    );
    expect403(
      await request(server())
        .delete(`/devices/${otherId}`)
        .set(bearer(phone.accessToken))
        .set(signedHeaders(phone.key, phone.deviceId, 'DELETE', `/devices/${otherId}`)),
    );
    for (const decision of ['approve', 'deny', 'not_me'] as const) {
      expect403(await approveChallenge(app, phone, randomUUID(), '42', decision));
    }
    // Not sensitive: profile and token refresh keep working.
    await request(server()).get('/me').set(bearer(phone.accessToken)).expect(200);
    const refreshed = await refreshRequest(app, phone);
    expect(refreshed.status).toBe(200);
    phone.accessToken = refreshed.body.accessToken;
    phone.refreshToken = refreshed.body.refreshToken;

    const blocked = await prisma.auditLog.findMany({
      where: { eventType: AuditEvent.DEVICE_INTEGRITY_BLOCKED, deviceId: phone.deviceId },
    });
    expect(blocked.length).toBeGreaterThanOrEqual(8);
    expect(blocked[0]?.result).toBe('denied');
    expect(JSON.stringify(blocked.map((b) => b.metadata))).not.toMatch(/accessToken|signature/i);

    // Back to monitor: the same device works again.
    await setPolicy(app, { attestationMode: 'monitor' });
    await request(server()).get('/backups').set(bearer(phone.accessToken)).expect(200);

    // Enforce: removing THIS phone (sign-out path) stays allowed.
    await setPolicy(app, { attestationMode: 'enforce' });
    await request(server())
      .delete(`/devices/${phone.deviceId}`)
      .set(bearer(phone.accessToken))
      .set(signedHeaders(phone.key, phone.deviceId, 'DELETE', `/devices/${phone.deviceId}`))
      .expect(204);
    await setPolicy(app, { attestationMode: 'off' });
  });

  it('enforce does not touch healthy devices', async () => {
    await setPolicy(app, { attestationMode: 'off' });
    const phone = await signInFirstDevice(app, (await createUser(app, { email: uniqueEmail('healthy') })).email);
    await prisma.device.update({ where: { id: phone.deviceId }, data: { attestationStatus: 'passed' } });
    await setPolicy(app, { attestationMode: 'enforce' });
    await request(server()).get('/backups').set(bearer(phone.accessToken)).expect(200);
    await setPolicy(app, { attestationMode: 'off' });
  });
});

describe('Final phase: App Attest assertion header (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const server = () => app.getHttpServer();
  const saved = { ...process.env };

  beforeAll(async () => {
    Object.assign(process.env, { APP_ATTEST_TEAM_ID: TEAM, APP_ATTEST_BUNDLE_ID: BUNDLE, APP_ATTEST_ENV: 'development' });
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await setPolicy(app, { attestationMode: 'off' });
  });

  afterAll(async () => {
    await app.close();
    process.env = saved;
  });

  it('valid assertion -> allowed + counter stored; replay -> 401 + audit; absent -> allowed', async () => {
    await flushRedis(app);
    const phone = await signInFirstDevice(app, (await createUser(app, { email: uniqueEmail('ios') })).email);
    const credKey = newKey();
    await prisma.device.update({
      where: { id: phone.deviceId },
      data: { platform: 'ios', appAttestPublicKey: credKey.spki.toString('base64'), appAttestCounter: 0 },
    });
    const call = (counter: number | null) => {
      const headers = signedHeaders(phone.key, phone.deviceId, 'GET', '/backups/latest');
      if (counter !== null) {
        const message = signedRequestMessage('GET', '/backups/latest', headers['X-OneAuth-Timestamp']!, headers['X-OneAuth-Nonce']!);
        headers['X-OneAuth-App-Assertion'] = appAssertion({ credKey, teamId: TEAM, bundleId: BUNDLE, counter, clientData: message });
      }
      return request(server()).get('/backups/latest').set(bearer(phone.accessToken)).set(headers);
    };
    expect((await call(1)).status).toBe(404); // passed the guards; no backup yet
    expect((await prisma.device.findUniqueOrThrow({ where: { id: phone.deviceId } })).appAttestCounter).toBe(1);
    const replay = await call(1);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');
    const audit = await prisma.auditLog.findFirst({
      where: { eventType: AuditEvent.DEVICE_APP_ASSERTION_FAILED, deviceId: phone.deviceId },
    });
    expect(audit?.metadata).toMatchObject({ reasons: expect.arrayContaining(['counter_not_increasing']) });
    expect((await call(null)).status).toBe(404);
    expect((await call(2)).status).toBe(404);
    // CORS: browsers may send the header (preflight lists it).
    const preflight = await request(server())
      .options('/backups/latest')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'x-oneauth-app-assertion');
    expect(String(preflight.headers['access-control-allow-headers']).toLowerCase()).toContain('x-oneauth-app-assertion');
  });
});

describe('Final phase: Android revocation status list (e2e, fake status server)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let statusServer: Server;
  let statusUrl: string;
  let list: { body: string; status: number } = { body: '{"entries":{}}', status: 200 };
  const rootChain: TestChain = makeCaChain('Revocation Test');

  beforeAll(async () => {
    statusServer = createServer((_req, res) => {
      res.writeHead(list.status, { 'content-type': 'application/json', 'cache-control': 'max-age=0' });
      res.end(list.body);
    });
    await new Promise<void>((resolve) => statusServer.listen(0, '127.0.0.1', resolve));
    statusUrl = `http://127.0.0.1:${(statusServer.address() as AddressInfo).port}/attestation/status`;
    const env = validateEnv({ ...process.env, CORS_ORIGINS: ALLOWED_ORIGIN });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ATTESTATION_VERIFIER)
      .useValue(
        new PlatformAttestationCore({
          googleRoots: [rootChain.root],
          revocation: new AttestationStatusList({ url: statusUrl, timeoutMs: 2000 }),
        }),
      )
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app, env);
    await app.init();
    await waitForRedisReady(app);
    prisma = app.get(PrismaService);
    await setPolicy(app, { attestationMode: 'monitor' });
  });

  afterAll(async () => {
    await setPolicy(app, { attestationMode: 'off' });
    await app.close();
    await new Promise<void>((resolve) => statusServer.close(() => resolve()));
  });

  async function register(revoke: 'leaf' | 'intermediate' | null) {
    await flushRedis(app);
    const user = await createUser(app, { email: uniqueEmail('revoke') });
    const ticket = await ticketFor(app, user.email);
    const key = newDeviceKey();
    const chain = androidAttestationChain({
      chain: rootChain,
      deviceKey: { privateKey: key.privateKey, publicKey: key.privateKey, spki: Buffer.from(key.spki, 'base64') },
      description: keyDescription({ challenge: keyAttestationChallenge(ticket.nonce) }),
    });
    if (revoke) {
      const cert = new X509Certificate(Buffer.from(chain[revoke === 'leaf' ? 0 : 1]!, 'base64'));
      list = { status: 200, body: JSON.stringify({ entries: { [serialKey(cert.serialNumber)]: { status: 'REVOKED', reason: 'KEY_COMPROMISE' } } }) };
    }
    const res = await registerDevice(app, ticket, { keyHardwareLevel: 'tee', keyAttestationChain: chain }, key);
    const audit = await prisma.auditLog.findFirst({
      where: { eventType: AuditEvent.DEVICE_ATTESTATION_CHECKED, actorId: user.id },
    });
    return { res, audit };
  }

  it('a revoked leaf or intermediate fails the key attestation (monitor still registers, audited)', async () => {
    for (const which of ['leaf', 'intermediate'] as const) {
      const { res, audit } = await register(which);
      expect(res.status).toBe(201);
      expect(res.body.device.attestationStatus).toBe('failed');
      expect(audit?.metadata).toMatchObject({ reasons: expect.arrayContaining(['key_attestation:certificate_revoked']) });
    }
  });

  it('a clean list passes the key check; when the list goes down the stale copy is used and flagged', async () => {
    list = { status: 200, body: '{"entries":{}}' };
    const clean = await register(null);
    // Play Integrity is not configured in tests -> overall "unverified", key check passed.
    expect(clean.res.body.device.attestationStatus).toBe('unverified');
    expect(clean.audit?.metadata).toMatchObject({ checks: { keyAttestation: { status: 'passed', details: { revocation: 'ok' } } } });

    list = { status: 503, body: 'down' };
    // The cached copy (max-age=0) is stale but younger than 7 days: it is
    // used and flagged. (No usable copy at all -> monitor fail-open /
    // enforce fail-closed: covered by the unit specs.)
    const stale = await register(null);
    expect(stale.audit?.metadata).toMatchObject({ reasons: expect.arrayContaining(['key_attestation:revocation_list_stale']) });
  });
});
