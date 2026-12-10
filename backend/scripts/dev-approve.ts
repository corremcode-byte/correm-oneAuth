/**
 * DEVELOPMENT ONLY - approve web admin sign-ins without a phone.
 *
 *   npm run dev:approve -- enroll [--email root@example.com]
 *       Registers a software-key "phone" for the superadmin (directly in the
 *       dev database) and saves its key to backend/.dev-device.json (git-ignored).
 *   npm run dev:approve -- list
 *       Shows the requests waiting for approval.
 *   npm run dev:approve -- approve [--number 42] [--auto] [--deny | --not-me] [--id <challenge id>]
 *       Answers the newest waiting request like the app would: asks for the
 *       2-digit number shown in the browser (or --number); --auto reads it
 *       from the dev Valkey instead (for scripted tests).
 *   npm run dev:approve -- remove
 *       Revokes the dev device and deletes the state file.
 *
 * Refused unless NODE_ENV=development. Logic + tests: src/dev-tools/dev-approve.ts.
 */
import {
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import { challengeKey } from '../src/challenges/challenge.store.js';
import { validateEnv } from '../src/config/env.schema.js';
import { loadEnvFile } from '../src/config/load-env.js';
import {
  assertDevelopment,
  challengeAnswer,
  decisionFrom,
  DevApproveError,
  type DevDeviceState,
  enrollmentRows,
  newSoftwareKey,
  parseArgs,
  type PendingChallenge,
  pickChallenge,
  signedRequestHeaders,
  validNumber,
} from '../src/dev-tools/dev-approve.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PG_SESSION_OPTIONS } from '../src/prisma/prisma.service.js';

/** CLI output (the lint rule allows console.error only). */
function out(line: string): void {
  process.stdout.write(`${line}
`);
}

const STATE_FILE = join(import.meta.dirname, '..', '.dev-device.json');

function readState(): DevDeviceState {
  if (!existsSync(STATE_FILE)) {
    throw new DevApproveError(
      'No dev device yet. Run: npm run dev:approve -- enroll',
    );
  }
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as DevDeviceState;
}

function writeState(state: DevDeviceState): void {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    chmodSync(STATE_FILE, 0o600);
  } catch {
    // Windows: file ACLs apply instead.
  }
}

async function http<T>(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : {};
  if (!res.ok) {
    const error = (json as { error?: { code?: string; message?: string } })
      .error;
    throw new DevApproveError(
      `${method} ${new URL(url).pathname} -> ${res.status} ${error?.code ?? ''} ${error?.message ?? ''}`.trim(),
    );
  }
  return json as T;
}

/** Signed refresh (like the app): returns an access token, stores the rotated refresh token. */
async function accessToken(state: DevDeviceState): Promise<string> {
  const tokens = await http<{ accessToken: string; refreshToken: string }>(
    'POST',
    `${state.apiBaseUrl}/auth/refresh`,
    signedRequestHeaders(state, 'POST', '/auth/refresh'),
    { refreshToken: state.refreshToken },
  );
  writeState({ ...state, refreshToken: tokens.refreshToken });
  return tokens.accessToken;
}

async function main(): Promise<void> {
  loadEnvFile();
  assertDevelopment(process.env.NODE_ENV);
  const env = validateEnv(process.env);
  const { command, options } = parseArgs(process.argv.slice(2));
  const apiBaseUrl =
    typeof options.api === 'string'
      ? options.api.replace(/\/+$/, '')
      : `http://localhost:${env.PORT}`;

  if (command === 'enroll') {
    const email = (
      typeof options.email === 'string'
        ? options.email
        : env.SEED_SUPERADMIN_EMAIL
    )?.toLowerCase();
    if (!email)
      throw new DevApproveError(
        'Pass --email or set SEED_SUPERADMIN_EMAIL in backend/.env.',
      );
    const prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: env.DATABASE_URL,
        options: PG_SESSION_OPTIONS,
      }),
    });
    try {
      const user = await prisma.user.findUnique({ where: { email } });
      if (!user || user.role !== 'superadmin' || user.status !== 'active') {
        throw new DevApproveError(
          `${email} is not an active superadmin in the dev database (run npm run seed).`,
        );
      }
      const key = newSoftwareKey();
      const rows = enrollmentRows({ userId: user.id, spki: key.spki });
      await prisma.$transaction(async (tx) => {
        await tx.device.create({ data: rows.device as never });
        await tx.refreshToken.create({ data: rows.refresh as never });
      });
      writeState({
        email,
        userId: user.id,
        deviceId: rows.device.id as string,
        privateKeyPem: key.privateKeyPem,
        refreshToken: rows.refreshToken,
        apiBaseUrl,
      });
      out(
        `Dev software-key phone registered for ${email} (device ${String(rows.device.id)}).`,
      );
      out(
        'Key saved to backend/.dev-device.json (git-ignored, never commit or share it).',
      );
    } finally {
      await prisma.$disconnect();
    }
    return;
  }

  if (command === 'list' || command === 'approve') {
    const state = { ...readState(), apiBaseUrl };
    const token = await accessToken(state);
    const { challenges } = await http<{ challenges: PendingChallenge[] }>(
      'GET',
      `${apiBaseUrl}/challenges/pending`,
      { Authorization: `Bearer ${token}` },
    );
    if (command === 'list') {
      if (challenges.length === 0) out('No requests waiting.');
      for (const c of challenges) {
        out(
          `${c.id}  ${c.type}  ${c.requestingApplication}  ${c.context.browser}  expires in ${c.expiresIn}s`,
        );
      }
      return;
    }
    const challenge = pickChallenge(
      challenges,
      typeof options.id === 'string' ? options.id : undefined,
    );
    const decision = decisionFrom(options);
    let number = '';
    if (decision === 'approve') {
      if (typeof options.number === 'string') {
        number = validNumber(options.number);
      } else if (options.auto) {
        const redis = new Redis(env.REDIS_URL, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
        });
        try {
          await redis.connect();
          number = validNumber(
            await redis.hget(
              challengeKey(state.userId, challenge.id),
              'number',
            ),
          );
        } finally {
          redis.disconnect();
        }
      } else {
        out(
          `Request: ${challenge.type} from ${challenge.context.browser} (${challenge.context.ip ?? 'unknown IP'})`,
        );
        const rl = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        try {
          number = validNumber(
            await rl.question('Type the number shown in the browser: '),
          );
        } finally {
          rl.close();
        }
      }
    }
    const answer = challengeAnswer(state, challenge.id, decision, number);
    const result = await http<{ status: string }>(
      'POST',
      `${apiBaseUrl}/challenges/${challenge.id}/response`,
      { Authorization: `Bearer ${token}`, ...answer.headers },
      answer.body,
    );
    out(`Answered ${challenge.id}: ${result.status}`);
    return;
  }

  if (command === 'remove') {
    const state = readState();
    const prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: env.DATABASE_URL,
        options: PG_SESSION_OPTIONS,
      }),
    });
    try {
      await prisma.device.updateMany({
        where: { id: state.deviceId, status: 'active' },
        data: {
          status: 'revoked',
          revokedAt: new Date(),
          revokeReason: 'dev_approve_removed',
        },
      });
      await prisma.refreshToken.updateMany({
        where: { deviceId: state.deviceId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: 'dev_approve_removed' },
      });
    } finally {
      await prisma.$disconnect();
    }
    rmSync(STATE_FILE, { force: true });
    out('Dev device revoked and backend/.dev-device.json deleted.');
    return;
  }

  out(
    readFileSync(import.meta.filename, 'utf8')
      .split('*/')[0]
      ?.replace(/^\/\*\*?/, '') ?? '',
  );
}

main().catch((error: unknown) => {
  console.error(
    error instanceof DevApproveError
      ? error.message
      : `dev-approve failed: ${error instanceof Error ? error.message : 'unknown error'}`,
  );
  process.exit(1);
});
