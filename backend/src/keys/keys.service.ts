import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { uuidv7 } from '../common/uuid.js';
import type { Env } from '../config/env.schema.js';
import type { SigningKey } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { decryptWithKek, encryptWithKek } from './key-encryption.js';

export interface ActiveSigningKey {
  kid: string;
  privateKey: KeyObject;
}

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  kid: string;
  alg: 'ES256';
  use: 'sig';
}

/** Arbitrary constant for pg_advisory_xact_lock: one rotation at a time. */
const ROTATION_LOCK_ID = 4_710_001;
const ACTIVE_CACHE_MS = 60_000;
const VERIFY_RELOAD_MIN_MS = 10_000;
/** Retired keys stay in JWKS for one access-token lifetime plus this margin. */
const RETENTION_MARGIN_SECONDS = 300;

function keyAad(kid: string, kekId: string): string {
  return `oneauth:signing-key:v1:${kid}:${kekId}`;
}

/**
 * Key Service (B11): ES256 signing keys, encrypted at rest with the KEK,
 * rotated every JWT_KEY_ROTATION_DAYS, published as JWKS. Private keys are
 * never logged, returned or kept anywhere except this process' memory.
 */
@Injectable()
export class KeysService {
  private readonly logger = new Logger(KeysService.name);
  private readonly kek: Buffer;
  private readonly kekId: string;
  private readonly rotationMs: number;
  private readonly retentionSeconds: number;
  private active: {
    key: ActiveSigningKey;
    activatedAt: number;
    cachedUntil: number;
  } | null = null;
  /** kid -> public key + end of retention (null = active key). */
  private verifyKeys = new Map<
    string,
    { key: KeyObject; until: number | null }
  >();
  private lastVerifyReload = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    const kek = config.get('KEK', { infer: true });
    if (!kek) throw new Error('KEK is not configured');
    this.kek = Buffer.from(kek, 'base64');
    this.kekId = config.get('KEK_ID', { infer: true });
    this.rotationMs =
      config.get('JWT_KEY_ROTATION_DAYS', { infer: true }) * 86_400_000;
    this.retentionSeconds =
      config.get('JWT_ACCESS_TOKEN_TTL_SECONDS', { infer: true }) +
      RETENTION_MARGIN_SECONDS;
  }

  /** Active key for signing; creates the first key / rotates when due. */
  async getActiveSigningKey(): Promise<ActiveSigningKey> {
    const now = Date.now();
    if (
      this.active &&
      this.active.cachedUntil > now &&
      !this.isDue(this.active.activatedAt, now)
    ) {
      return this.active.key;
    }
    let row = await this.prisma.signingKey.findFirst({
      where: { status: 'active' },
    });
    if (!row || this.isDue(row.activatedAt.getTime(), now)) {
      row = await this.rotate(false);
    }
    const key = { kid: row.id, privateKey: this.decryptPrivateKey(row) };
    this.active = {
      key,
      activatedAt: row.activatedAt.getTime(),
      cachedUntil: now + ACTIVE_CACHE_MS,
    };
    return key;
  }

  /** Called by the maintenance worker. Returns true if a new key was created. */
  async rotateIfDue(): Promise<boolean> {
    const current = await this.prisma.signingKey.findFirst({
      where: { status: 'active' },
    });
    if (current && !this.isDue(current.activatedAt.getTime(), Date.now()))
      return false;
    const next = await this.rotate(false);
    return next.id !== current?.id;
  }

  /**
   * Creates a new active key and retires the current one (kept for
   * verification). Serialised across instances with an advisory lock; re-checks
   * inside the lock so concurrent callers do not rotate twice.
   */
  async rotate(force: boolean): Promise<SigningKey> {
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(${ROTATION_LOCK_ID})`;
      const now = new Date();
      const current = await tx.signingKey.findFirst({
        where: { status: 'active' },
      });
      if (
        current &&
        !force &&
        !this.isDue(current.activatedAt.getTime(), now.getTime())
      ) {
        return {
          row: current,
          rotated: false,
          previousId: null as string | null,
        };
      }
      if (current) {
        await tx.signingKey.update({
          where: { id: current.id },
          data: {
            status: 'retired',
            retiredAt: now,
            verifyUntil: new Date(now.getTime() + this.retentionSeconds * 1000),
          },
        });
      }
      const kid = uuidv7(now.getTime());
      const { privateKey, publicKey } = generateKeyPairSync('ec', {
        namedCurve: 'P-256',
      });
      const der = privateKey.export({ format: 'der', type: 'pkcs8' });
      const jwk = publicKey.export({ format: 'jwk' });
      const row = await tx.signingKey.create({
        data: {
          id: kid,
          alg: 'ES256',
          publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
          privateKeyCiphertext: new Uint8Array(
            encryptWithKek(this.kek, der, keyAad(kid, this.kekId)),
          ),
          kekId: this.kekId,
          status: 'active',
          activatedAt: now,
        },
      });
      der.fill(0);
      return { row, rotated: true, previousId: current?.id ?? null };
    });

    if (result.rotated) {
      this.active = null;
      this.lastVerifyReload = 0;
      this.logger.log(`Signing key rotated (new kid ${result.row.id})`);
      await this.audit.record({
        eventType: AuditEvent.SIGNING_KEY_ROTATED,
        result: 'success',
        actorType: 'system',
        metadata: {
          kid: result.row.id,
          previousKid: result.previousId,
          forced: force,
        },
      });
    }
    return result.row;
  }

  /** Public key for a `kid` (active or retired-but-retained); null if unknown. */
  async getVerificationKey(kid: string): Promise<KeyObject | null> {
    const usable = (): KeyObject | null => {
      const entry = this.verifyKeys.get(kid);
      if (!entry) return null;
      // A retired key stops verifying at verifyUntil even if it is cached.
      if (entry.until !== null && entry.until <= Date.now()) {
        this.verifyKeys.delete(kid);
        return null;
      }
      return entry.key;
    };
    const cached = usable();
    if (cached) return cached;
    if (Date.now() - this.lastVerifyReload < VERIFY_RELOAD_MIN_MS) return null;
    await this.reloadVerificationKeys();
    return usable();
  }

  async getJwks(): Promise<{ keys: PublicJwk[] }> {
    const rows = await this.publishedKeys();
    return {
      keys: rows.map((row) => {
        const jwk = row.publicJwk as { x: string; y: string };
        return {
          kty: 'EC',
          crv: 'P-256',
          x: jwk.x,
          y: jwk.y,
          kid: row.id,
          alg: 'ES256',
          use: 'sig',
        };
      }),
    };
  }

  private async reloadVerificationKeys(): Promise<void> {
    const rows = await this.publishedKeys();
    const next = new Map<string, { key: KeyObject; until: number | null }>();
    for (const row of rows) {
      const jwk = row.publicJwk as JsonWebKey;
      next.set(row.id, {
        key: createPublicKey({
          key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
          format: 'jwk',
        }),
        until:
          row.status === 'retired' ? (row.verifyUntil?.getTime() ?? 0) : null,
      });
    }
    this.verifyKeys = next;
    this.lastVerifyReload = Date.now();
  }

  private publishedKeys(): Promise<SigningKey[]> {
    return this.prisma.signingKey.findMany({
      where: {
        OR: [
          { status: 'active' },
          { status: 'retired', verifyUntil: { gt: new Date() } },
        ],
      },
      orderBy: { activatedAt: 'desc' },
    });
  }

  private decryptPrivateKey(row: SigningKey): KeyObject {
    if (row.kekId !== this.kekId) {
      throw new Error(
        `Signing key ${row.id} is encrypted with KEK "${row.kekId}" but the configured KEK_ID is "${this.kekId}"`,
      );
    }
    const der = decryptWithKek(
      this.kek,
      Buffer.from(row.privateKeyCiphertext),
      keyAad(row.id, row.kekId),
    );
    try {
      return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    } finally {
      der.fill(0);
    }
  }

  private isDue(activatedAt: number, now: number): boolean {
    return activatedAt + this.rotationMs <= now;
  }
}
