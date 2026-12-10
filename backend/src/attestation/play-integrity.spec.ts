import { generateKeyPairSync } from 'node:crypto';
import { decodeJwt } from 'jose';
import { playIntegrityRequestHash } from './integrity-messages.js';
import {
  evaluatePlayIntegrityVerdict,
  PLAY_INTEGRITY_SCOPE,
  PlayIntegrityClient,
  PlayIntegrityHttpError,
  type PlayIntegrityPayload,
} from './play-integrity.js';

const PKG = 'com.correm.oneauth';
const NONCE = 'registration-nonce-0123456789';
const NOW = 1_765_000_000_000;

function payload(
  overrides: Partial<PlayIntegrityPayload> = {},
): PlayIntegrityPayload {
  return {
    requestDetails: {
      requestPackageName: PKG,
      requestHash: playIntegrityRequestHash(NONCE),
      timestampMillis: String(NOW - 10_000),
    },
    appIntegrity: {
      appRecognitionVerdict: 'PLAY_RECOGNIZED',
      packageName: PKG,
      versionCode: '7',
    },
    deviceIntegrity: {
      deviceRecognitionVerdict: [
        'MEETS_BASIC_INTEGRITY',
        'MEETS_DEVICE_INTEGRITY',
      ],
    },
    ...overrides,
  };
}

const evaluate = (p: PlayIntegrityPayload) =>
  evaluatePlayIntegrityVerdict(p, { packageName: PKG, nonce: NONCE, now: NOW });

describe('evaluatePlayIntegrityVerdict', () => {
  it('passes a fresh, bound, Play-recognized verdict on a genuine device', () => {
    expect(evaluate(payload())).toEqual({
      ok: true,
      reasons: [],
      deviceVerdicts: ['MEETS_BASIC_INTEGRITY', 'MEETS_DEVICE_INTEGRITY'],
      appVerdict: 'PLAY_RECOGNIZED',
    });
    expect(
      evaluate(
        payload({
          deviceIntegrity: {
            deviceRecognitionVerdict: ['MEETS_STRONG_INTEGRITY'],
          },
        }),
      ).ok,
    ).toBe(true);
  });

  it('fails a verdict for another nonce / package (replay or other app)', () => {
    expect(
      evaluate(
        payload({
          requestDetails: {
            ...payload().requestDetails,
            requestHash: playIntegrityRequestHash('x'),
          },
        }),
      ).reasons,
    ).toEqual(['request_hash_mismatch']);
    expect(
      evaluate(
        payload({
          requestDetails: {
            ...payload().requestDetails,
            requestPackageName: 'com.evil',
          },
        }),
      ).reasons,
    ).toEqual(['request_package_mismatch']);
    expect(
      evaluate(
        payload({
          appIntegrity: {
            appRecognitionVerdict: 'PLAY_RECOGNIZED',
            packageName: 'com.evil',
          },
        }),
      ).reasons,
    ).toEqual(['app_package_mismatch']);
  });

  it('fails stale, future-dated and missing timestamps', () => {
    for (const ts of [
      String(NOW - 6 * 60_000),
      String(NOW + 2 * 60_000),
      undefined,
    ]) {
      const p = payload();
      p.requestDetails = { ...p.requestDetails, timestampMillis: ts };
      expect(evaluate(p).reasons).toEqual(['verdict_stale']);
    }
  });

  it('fails side-loaded apps and rooted / emulated devices', () => {
    expect(
      evaluate(
        payload({
          appIntegrity: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION' },
        }),
      ).reasons,
    ).toEqual(['app_not_play_recognized']);
    expect(
      evaluate(
        payload({
          deviceIntegrity: {
            deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'],
          },
        }),
      ).reasons,
    ).toEqual(['device_integrity_not_met']);
    expect(evaluate(payload({ deviceIntegrity: {} })).reasons).toEqual([
      'device_integrity_not_met',
    ]);
    expect(evaluate({}).ok).toBe(false);
  });
});

describe('PlayIntegrityClient', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serviceAccount = {
    client_email: 'verifier@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };

  function fakeFetch(decode: () => Response) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fn = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init: init ?? {} });
      if (url.includes('/token')) {
        return Promise.resolve(
          Response.json({ access_token: 'access-1', expires_in: 3600 }),
        );
      }
      return Promise.resolve(decode());
    });
    return { fn: fn as unknown as typeof fetch, calls };
  }

  it('gets an OAuth token (playintegrity scope) and decodes the token for the package', async () => {
    const { fn, calls } = fakeFetch(() =>
      Response.json({ tokenPayloadExternal: payload() }),
    );
    const client = new PlayIntegrityClient({
      packageName: PKG,
      serviceAccount,
      fetch: fn,
      tokenUri: 'https://oauth.test/token',
      baseUrl: 'https://pi.test',
      now: () => NOW,
    });
    await expect(client.decode('integrity-token')).resolves.toEqual(payload());
    await client.decode('integrity-token-2');
    // Token cached: one OAuth call for two decodes.
    expect(calls.filter((c) => c.url.includes('/token'))).toHaveLength(1);
    const assertion = new URLSearchParams(calls[0]!.init.body as string).get(
      'assertion',
    ) as string;
    expect(decodeJwt(assertion)).toMatchObject({
      scope: PLAY_INTEGRITY_SCOPE,
      iss: serviceAccount.client_email,
    });
    expect(calls[1]!.url).toBe(
      `https://pi.test/v1/${PKG}:decodeIntegrityToken`,
    );
    expect(calls[1]!.init.headers).toMatchObject({
      authorization: 'Bearer access-1',
    });
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({
      integrityToken: 'integrity-token',
    });
  });

  it('maps HTTP 400 to an invalid token and other failures to outages', async () => {
    const bad = new PlayIntegrityClient({
      packageName: PKG,
      serviceAccount,
      fetch: fakeFetch(() => new Response('{}', { status: 400 })).fn,
      tokenUri: 'https://oauth.test/token',
    });
    const error = await bad.decode('t').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlayIntegrityHttpError);
    expect((error as PlayIntegrityHttpError).invalidToken).toBe(true);
    const down = new PlayIntegrityClient({
      packageName: PKG,
      serviceAccount,
      fetch: fakeFetch(() => new Response('{}', { status: 503 })).fn,
      tokenUri: 'https://oauth.test/token',
    });
    const outage = await down.decode('t').catch((e: unknown) => e);
    expect((outage as PlayIntegrityHttpError).invalidToken).toBe(false);
    const empty = new PlayIntegrityClient({
      packageName: PKG,
      serviceAccount,
      fetch: fakeFetch(() => Response.json({})).fn,
      tokenUri: 'https://oauth.test/token',
    });
    await expect(empty.decode('t')).rejects.toThrow(/no payload/);
  });
});
