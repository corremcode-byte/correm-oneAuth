import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
} from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { validateEnv } from '../../src/config/env.schema.js';
import { PasswordHasher } from '../../src/credentials/password-hasher.service.js';
import { challengeResponseMessage } from '../../src/challenges/challenge.types.js';
import {
  registrationMessage,
  signedRequestMessage,
} from '../../src/devices/public-key.js';
import type {
  EmailTemplate,
  EmailTemplateData,
} from '../../src/notifications/email-templates.js';
import {
  emailPayloadAad,
  type EmailJobData,
  type EmailJobPayload,
} from '../../src/notifications/notifications.service.js';
import { PayloadCipher } from '../../src/notifications/payload-crypto.js';
import { EMAIL_QUEUE } from '../../src/notifications/queues.js';
import { PoliciesService } from '../../src/policies/policies.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { REDIS_CLIENT } from '../../src/redis/redis.module.js';

export const ALLOWED_ORIGIN = 'http://localhost:5710';
/** Passes the password policy (long, not common, no personal info). */
export const STRONG_PASSWORD = 'violet-harbor-lantern-93';
export const OTHER_STRONG_PASSWORD = 'quiet-meadow-copper-57';

export async function createTestApp(): Promise<NestExpressApplication> {
  const env = validateEnv({ ...process.env, CORS_ORIGINS: ALLOWED_ORIGIN });
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  configureApp(app, env);
  await app.init();
  await waitForRedisReady(app);
  return app;
}

/**
 * The shared Redis client connects asynchronously and has the offline queue
 * disabled (fail fast in production), so a request sent right after
 * app.init() could see "Stream isn't writeable". Tests wait for 'ready'.
 * 15 s: several suites connect in parallel and a loaded dev machine can
 * take more than 5 s (seen once as a flaky admin suite failure).
 */
export async function waitForRedisReady(
  app: NestExpressApplication,
  timeoutMs = 15_000,
): Promise<void> {
  const redis = app.get<Redis>(REDIS_CLIENT);
  if (redis.status === 'ready') return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      redis.off('ready', onReady);
      reject(new Error(`Redis not ready after ${timeoutMs} ms`));
    }, timeoutMs);
    function onReady(): void {
      clearTimeout(timer);
      resolve();
    }
    redis.once('ready', onReady);
  });
}

/**
 * Clean slate: empties every table except audit_logs (append-only by design:
 * TRUNCATE is blocked by a trigger) and flushes the test Redis DB (rate-limit
 * counters, OTPs, nonces, queued emails). Tests use unique emails, so old
 * audit rows never interfere.
 */
export async function resetState(app: NestExpressApplication): Promise<void> {
  const prisma = app.get(PrismaService);
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE refresh_tokens, recovery_codes, action_tokens, devices, users, security_policies RESTART IDENTITY CASCADE',
  );
  await app.get<Redis>(REDIS_CLIENT).flushdb();
  app.get(PoliciesService).invalidate();
}

/** Clears only Redis (rate-limit windows etc.) between tests of one file. */
export async function flushRedis(app: NestExpressApplication): Promise<void> {
  await app.get<Redis>(REDIS_CLIENT).flushdb();
}

export async function setPolicy(
  app: NestExpressApplication,
  data: {
    selfSignup?: boolean;
    allowedEmailDomains?: string[];
    maxDevices?: number;
    minAppVersion?: { android: string; ios: string };
    // Phase 7
    attestationMode?: 'off' | 'monitor' | 'enforce';
    riskPolicy?: Record<string, number | boolean>;
  },
): Promise<void> {
  const prisma = app.get(PrismaService);
  const row = await prisma.securityPolicy.findFirst();
  const defaults = {
    passwordPolicy: {},
    lockoutPolicy: {},
    sessionPolicy: {},
    minAppVersion: { android: '0.0.0', ios: '0.0.0' },
  };
  if (row) await prisma.securityPolicy.update({ where: { id: row.id }, data });
  else await prisma.securityPolicy.create({ data: { ...defaults, ...data } });
  app.get(PoliciesService).invalidate();
}

let emailCounter = 0;
export function uniqueEmail(prefix = 'user'): string {
  emailCounter += 1;
  return `${prefix}.${Date.now().toString(36)}${emailCounter}@example.com`;
}

export async function createUser(
  app: NestExpressApplication,
  opts: {
    email?: string;
    password?: string;
    role?: 'user' | 'superadmin';
    status?: 'active' | 'disabled' | 'invited' | 'locked';
  } = {},
): Promise<{ id: string; email: string; password: string }> {
  const email = opts.email ?? uniqueEmail();
  const password = opts.password ?? STRONG_PASSWORD;
  const user = await app.get(PrismaService).user.create({
    data: {
      email,
      role: opts.role ?? 'user',
      status: opts.status ?? 'active',
      emailVerifiedAt: new Date(),
      passwordHash: await app.get(PasswordHasher).hash(password),
      passwordChangedAt: new Date(),
    },
  });
  return { id: user.id, email, password };
}

// ---------------------------------------------------------------- emails ----

export interface SentEmail<T extends EmailTemplate = EmailTemplate> {
  to: string;
  template: T;
  data: EmailTemplateData[T];
}

/** Decrypts the queued (not yet sent: no worker in e2e) email jobs. */
export async function queuedEmails(
  app: NestExpressApplication,
): Promise<SentEmail[]> {
  const queue = app.get<Queue<EmailJobData>>(getQueueToken(EMAIL_QUEUE));
  const jobs = await queue.getJobs([
    'waiting',
    'delayed',
    'prioritized',
    'active',
    'completed',
    'failed',
  ]);
  const cipher = new PayloadCipher(
    Buffer.from(process.env.KEK ?? '', 'base64'),
  );
  return jobs
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((job) => {
      const payload = cipher.decrypt<EmailJobPayload>(
        job.data.payload,
        emailPayloadAad(job.data.template),
      );
      return { to: payload.to, template: payload.template, data: payload.data };
    });
}

export async function lastEmail<T extends EmailTemplate>(
  app: NestExpressApplication,
  to: string,
  template: T,
): Promise<SentEmail<T> | undefined> {
  const all = await queuedEmails(app);
  return all
    .filter((e): e is SentEmail<T> => e.to === to && e.template === template)
    .at(-1);
}

export async function lastOtpCode(
  app: NestExpressApplication,
  to: string,
): Promise<string> {
  const email = await lastEmail(app, to, 'otp');
  if (!email) throw new Error(`no OTP email queued for ${to}`);
  return email.data.code;
}

/** Token from an invite / reset link (`...#token=<value>`). */
export function tokenFromLink(link: string): string {
  const token = new URL(link).hash.replace(/^#token=/, '');
  if (!token) throw new Error('link has no token fragment');
  return token;
}

// --------------------------------------------------------------- devices ----

export interface TestDeviceKey {
  privateKey: KeyObject;
  spki: string;
}

export function newDeviceKey(): TestDeviceKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  return {
    privateKey,
    spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

export function signRaw(
  key: TestDeviceKey,
  message: Buffer,
  encoding: 'ieee-p1363' | 'der' = 'ieee-p1363',
): string {
  return sign('sha256', message, {
    key: key.privateKey,
    dsaEncoding: encoding,
  }).toString('base64');
}

export function signedHeaders(
  key: TestDeviceKey,
  deviceId: string,
  method: string,
  path: string,
  overrides: { timestamp?: number; nonce?: string } = {},
): Record<string, string> {
  const timestamp = String(
    overrides.timestamp ?? Math.floor(Date.now() / 1000),
  );
  const nonce = overrides.nonce ?? randomBytes(16).toString('base64url');
  return {
    'X-OneAuth-Device-Id': deviceId,
    'X-OneAuth-Timestamp': timestamp,
    'X-OneAuth-Nonce': nonce,
    'X-OneAuth-Signature': signRaw(
      key,
      signedRequestMessage(method, path, timestamp, nonce),
    ),
  };
}

export interface SignedInDevice {
  userId?: string;
  email: string;
  deviceId: string;
  key: TestDeviceKey;
  accessToken: string;
  refreshToken: string;
  recoveryCodes?: string[];
}

/** POST /devices with a ticket from /auth/verify-otp. */
export async function registerDevice(
  app: NestExpressApplication,
  ticket: { registrationTicket: string; nonce: string },
  extra: Record<string, unknown> = {},
  key: TestDeviceKey = newDeviceKey(),
): Promise<request.Response & { key: TestDeviceKey }> {
  const res = await request(app.getHttpServer())
    .post('/devices')
    .send({
      registrationTicket: ticket.registrationTicket,
      publicKey: key.spki,
      signature: signRaw(key, registrationMessage(ticket.nonce)),
      platform: 'android',
      keyHardwareLevel: 'strongbox',
      model: 'Pixel 9',
      osVersion: '16',
      appVersion: '1.0.0',
      ...extra,
    });
  return Object.assign(res, { key });
}

/** Full first-device flow: login -> OTP email -> verify -> register device. */
export async function signInFirstDevice(
  app: NestExpressApplication,
  email: string,
  password: string = STRONG_PASSWORD,
): Promise<SignedInDevice> {
  const server = app.getHttpServer();
  const login = await request(server)
    .post('/auth/login')
    .send({ email, password })
    .expect(200);
  const code = await lastOtpCode(app, email);
  const verified = await request(server)
    .post('/auth/verify-otp')
    .send({ otpId: login.body.otpId, code })
    .expect(200);
  const device = await registerDevice(app, verified.body);
  if (device.status !== 201)
    throw new Error(
      `device registration failed: ${device.status} ${JSON.stringify(device.body)}`,
    );
  return {
    email,
    deviceId: device.body.device.id,
    key: device.key,
    accessToken: device.body.tokens.accessToken,
    refreshToken: device.body.tokens.refreshToken,
    recoveryCodes: device.body.recoveryCodes,
  };
}

export function refreshRequest(
  app: NestExpressApplication,
  device: SignedInDevice,
  refreshToken = device.refreshToken,
): request.Test {
  return request(app.getHttpServer())
    .post('/auth/refresh')
    .set(signedHeaders(device.key, device.deviceId, 'POST', '/auth/refresh'))
    .send({ refreshToken });
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

// ------------------------------------------------------------- Phase 6 ----

/** The phone answers a challenge (one body signature, doc 4.6). */
export function approveChallenge(
  app: NestExpressApplication,
  device: SignedInDevice,
  id: string,
  number: string,
  decision: 'approve' | 'deny' | 'not_me' = 'approve',
): request.Test {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('base64url');
  const signature = signRaw(
    device.key,
    challengeResponseMessage(
      id,
      decision,
      decision === 'approve' ? number : '',
      timestamp,
      nonce,
    ),
  );
  return request(app.getHttpServer())
    .post(`/challenges/${id}/response`)
    .set(bearer(device.accessToken))
    .set({
      'X-OneAuth-Device-Id': device.deviceId,
      'X-OneAuth-Timestamp': timestamp,
      'X-OneAuth-Nonce': nonce,
    })
    .send({
      decision,
      ...(decision === 'approve' ? { number } : {}),
      signature,
    });
}

export interface AdminBrowser {
  /** "Cookie" header value (name=value). */
  cookie: string;
  csrfToken: string;
  sessionId: string;
  /** Raw Set-Cookie header of the approval response. */
  setCookie: string;
}

/** Cookie + CSRF + Origin: what the admin console sends on every request. */
export function adminHeaders(browser: AdminBrowser): Record<string, string> {
  return {
    Cookie: browser.cookie,
    'X-CSRF-Token': browser.csrfToken,
    Origin: ALLOWED_ORIGIN,
  };
}

/** Full web admin sign-in: password -> phone approves (number) -> cookie. */
export async function adminLogin(
  app: NestExpressApplication,
  phone: SignedInDevice,
  password: string = STRONG_PASSWORD,
): Promise<AdminBrowser> {
  const server = app.getHttpServer();
  const login = await request(server)
    .post('/admin/auth/login')
    .set('Origin', ALLOWED_ORIGIN)
    .send({ email: phone.email, password });
  if (login.status !== 200)
    throw new Error(
      `admin login failed: ${login.status} ${JSON.stringify(login.body)}`,
    );
  const { challengeId, challengeToken, number } = login.body as {
    challengeId: string;
    challengeToken: string;
    number: string;
  };
  const answered = await approveChallenge(app, phone, challengeId, number);
  if (answered.status !== 200)
    throw new Error(
      `approval failed: ${answered.status} ${JSON.stringify(answered.body)}`,
    );
  const status = await request(server)
    .get(`/admin/auth/challenge-status/${challengeId}`)
    .set('X-OneAuth-Challenge-Token', challengeToken);
  if (status.status !== 200 || status.body.status !== 'approved')
    throw new Error(
      `no admin session: ${status.status} ${JSON.stringify(status.body)}`,
    );
  const setCookie =
    ([] as string[]).concat(status.headers['set-cookie'] ?? [])[0] ?? '';
  return {
    cookie: setCookie.split(';')[0] ?? '',
    csrfToken: status.body.session.csrfToken as string,
    sessionId: status.body.session.session.id as string,
    setCookie,
  };
}

/** Fresh push re-approval for sensitive actions (doc 9.9). */
export async function adminReauth(
  app: NestExpressApplication,
  phone: SignedInDevice,
  browser: AdminBrowser,
): Promise<void> {
  const server = app.getHttpServer();
  const started = await request(server)
    .post('/admin/auth/reauth')
    .set(adminHeaders(browser))
    .expect(200);
  await approveChallenge(
    app,
    phone,
    started.body.challengeId,
    started.body.number,
  ).expect(200);
  const status = await request(server)
    .get(`/admin/auth/reauth/${started.body.challengeId}`)
    .set(adminHeaders(browser))
    .expect(200);
  if (status.body.status !== 'approved')
    throw new Error(`reauth not approved: ${JSON.stringify(status.body)}`);
}
