import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  errors,
  jwtVerify,
  SignJWT,
  type JWTHeaderParameters,
  type JWTPayload,
} from 'jose';
import { randomUUID } from 'node:crypto';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { Env } from '../config/env.schema.js';
import { KeysService } from '../keys/keys.service.js';

export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  /** Device id the token is bound to. */
  did: string;
  scope: string;
  jti: string;
  iat: number;
  exp: number;
}

export interface SignedAccessToken {
  token: string;
  expiresIn: number;
  jti: string;
}

/** RFC 9068 media type for JWT access tokens. */
const TOKEN_TYPE = 'at+jwt';
const CLOCK_TOLERANCE_SECONDS = 5;

/**
 * Access tokens (doc 7.4): JWT ES256, 10 min, claims sub, did, scope, iss, aud,
 * iat, exp, jti. Verification enforces the ES256 allow-list, typ, iss, aud,
 * exp and the key id (kid) from the Key Service.
 */
@Injectable()
export class AccessTokenService {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly ttlSeconds: number;

  constructor(
    private readonly keys: KeysService,
    config: ConfigService<Env, true>,
  ) {
    this.issuer = config.get('JWT_ISSUER', { infer: true });
    this.audience = config.get('JWT_AUDIENCE', { infer: true });
    this.ttlSeconds = config.get('JWT_ACCESS_TOKEN_TTL_SECONDS', {
      infer: true,
    });
  }

  async sign(input: {
    userId: string;
    deviceId: string;
    scope: string;
  }): Promise<SignedAccessToken> {
    const { kid, privateKey } = await this.keys.getActiveSigningKey();
    const jti = randomUUID();
    const token = await new SignJWT({ did: input.deviceId, scope: input.scope })
      .setProtectedHeader({ alg: 'ES256', kid, typ: TOKEN_TYPE })
      .setSubject(input.userId)
      .setIssuer(this.issuer)
      .setAudience(this.audience)
      .setIssuedAt()
      .setExpirationTime(`${this.ttlSeconds}s`)
      .setJti(jti)
      .sign(privateKey);
    return { token, expiresIn: this.ttlSeconds, jti };
  }

  /** Throws 401 UNAUTHENTICATED (or ACCESS_TOKEN_EXPIRED) for any invalid token. */
  async verify(token: string): Promise<AccessTokenClaims> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(
        token,
        async (header: JWTHeaderParameters) => {
          const key = header.kid
            ? await this.keys.getVerificationKey(header.kid)
            : null;
          if (!key) throw new errors.JWKSNoMatchingKey();
          return key;
        },
        {
          algorithms: ['ES256'],
          issuer: this.issuer,
          audience: this.audience,
          typ: TOKEN_TYPE,
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          requiredClaims: ['sub', 'jti', 'iat', 'exp'],
        },
      ));
    } catch (error) {
      if (error instanceof errors.JWTExpired) {
        throw new ApiError(
          HttpStatus.UNAUTHORIZED,
          ErrorCode.ACCESS_TOKEN_EXPIRED,
          'The access token has expired. Refresh it and retry.',
        );
      }
      throw ApiError.unauthenticated('The access token is invalid.');
    }

    const { sub, jti, iat, exp } = payload;
    const did: unknown = payload.did;
    const scope: unknown = payload.scope;
    if (
      typeof sub !== 'string' ||
      typeof jti !== 'string' ||
      typeof iat !== 'number' ||
      typeof exp !== 'number' ||
      typeof did !== 'string' ||
      typeof scope !== 'string'
    ) {
      throw ApiError.unauthenticated('The access token is invalid.');
    }
    return { sub, did, scope, jti, iat, exp };
  }
}
