/**
 * @jest-environment node
 *
 * Cross-check with the BACKEND's own code: messages built by the app and
 * signed like the native module (P-256, SHA-256, DER) must verify with
 * backend/src/devices/public-key.ts.
 */
import { createPublicKey, randomBytes } from 'node:crypto';
import {
  registrationMessage as backendRegistrationMessage,
  signedRequestMessage as backendSignedRequestMessage,
  verifyP256Signature,
} from '../../../backend/src/devices/public-key';
import {
  bytesToBase64,
  bytesToBase64Url,
  buildSignatureHeaders,
  CHALLENGE_PREFIX,
  challengeResponseMessage,
  NONCE_PATTERN,
  registrationMessage,
  signedRequestMessage,
  TIMESTAMP_PATTERN,
  unixSeconds,
  utf8ToBase64,
} from '../../src/api/signing';
import { challengeResponseMessage as backendChallengeResponseMessage } from '../../../backend/src/challenges/challenge.types';
import { SoftwareDeviceKey } from '../fakes/softwareDeviceKey';

function backendKey(spki: string) {
  return createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' });
}

describe('base64 helpers', () => {
  it.each([0, 1, 2, 3, 4, 5, 31, 32, 33, 64, 255])('matches Buffer for %i bytes', (n) => {
    const bytes = randomBytes(n);
    expect(bytesToBase64(bytes)).toBe(bytes.toString('base64'));
    expect(bytesToBase64Url(bytes)).toBe(bytes.toString('base64url'));
  });

  it('encodes UTF-8 (non-ASCII) like Buffer', () => {
    const text = 'ONEAUTH\nपासवर्ड ✓ /devices?x=1';
    expect(utf8ToBase64(text)).toBe(Buffer.from(text, 'utf8').toString('base64'));
  });
});

describe('message builders = backend builders (byte for byte)', () => {
  it('registration message', () => {
    const nonce = randomBytes(32).toString('base64url');
    expect(Buffer.from(registrationMessage(nonce), 'utf8')).toEqual(
      backendRegistrationMessage(nonce),
    );
  });

  it.each([
    ['POST', '/auth/refresh'],
    ['delete', '/devices/0193f0a0-0000-7000-8000-000000000001'],
    ['GET', '/admin/audit?limit=10&cursor=abc'],
  ])('signed request message %s %s', (method, path) => {
    const ts = '1765100000';
    const nonce = 'n'.repeat(32);
    expect(Buffer.from(signedRequestMessage(method, path, ts, nonce), 'utf8')).toEqual(
      backendSignedRequestMessage(method, path, ts, nonce),
    );
  });

  it('timestamps are Unix SECONDS matching the backend pattern', () => {
    const ts = unixSeconds(Date.UTC(2026, 11, 7, 10, 0, 0, 999));
    expect(ts).toBe('1796637600');
    expect(TIMESTAMP_PATTERN.test(ts)).toBe(true);
  });
});

describe('signatures verify with the backend verifier', () => {
  it('registration signature (DER) is accepted', async () => {
    const key = new SoftwareDeviceKey();
    const { publicKey } = await key.generateKey();
    const nonce = randomBytes(32).toString('base64url');
    const sig = await key.sign(utf8ToBase64(registrationMessage(nonce)), 'prompt');
    expect(
      verifyP256Signature(backendKey(publicKey), backendRegistrationMessage(nonce), sig),
    ).toBe(true);
    // A different nonce must fail.
    expect(
      verifyP256Signature(backendKey(publicKey), backendRegistrationMessage(`${nonce}x`), sig),
    ).toBe(false);
  });

  it('request signature headers are valid for the exact method + path', async () => {
    const key = new SoftwareDeviceKey();
    const { publicKey } = await key.generateKey();
    const headers = await buildSignatureHeaders({
      deviceId: 'dev-1',
      method: 'delete',
      path: '/devices/abc',
      nowMs: Date.now(),
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      signer: key,
      promptText: 'Confirm',
    });
    const ts = headers['X-OneAuth-Timestamp']!;
    const nonce = headers['X-OneAuth-Nonce']!;
    expect(NONCE_PATTERN.test(nonce)).toBe(true);
    expect(TIMESTAMP_PATTERN.test(ts)).toBe(true);
    expect(headers['X-OneAuth-Device-Id']).toBe('dev-1');
    const sig = headers['X-OneAuth-Signature']!;
    expect(
      verifyP256Signature(
        backendKey(publicKey),
        backendSignedRequestMessage('DELETE', '/devices/abc', ts, nonce),
        sig,
      ),
    ).toBe(true);
    expect(
      verifyP256Signature(
        backendKey(publicKey),
        backendSignedRequestMessage('DELETE', '/devices/other', ts, nonce),
        sig,
      ),
    ).toBe(false);
    expect(key.prompts).toEqual(['Confirm']);
  });

  it('nonces are unique per request', async () => {
    const key = new SoftwareDeviceKey();
    await key.generateKey();
    const make = () =>
      buildSignatureHeaders({
        deviceId: 'd',
        method: 'POST',
        path: '/auth/refresh',
        nowMs: Date.now(),
        randomBytes: (n) => Uint8Array.from(randomBytes(n)),
        signer: key,
        promptText: 'p',
      });
    const [a, b] = await Promise.all([make(), make()]);
    expect(a['X-OneAuth-Nonce']).not.toBe(b['X-OneAuth-Nonce']);
  });
});

describe('Phase 4: challenge response message (body signature)', () => {
  const id = '0193a1b2-0000-7000-8000-0000000000c1';

  it.each([
    ['approve', '47'],
    ['deny', ''],
    ['not_me', ''],
  ] as const)('%s: byte-identical to the backend builder', (decision, number) => {
    // The backend builds a UTF-8 Buffer; compare the exact bytes.
    expect(
      Buffer.from(challengeResponseMessage(id, decision, number, '1765000000', 'nonce_ABCDEFGHIJKLMNOP'), 'utf8'),
    ).toEqual(
      Buffer.from(backendChallengeResponseMessage(id, decision, number, '1765000000', 'nonce_ABCDEFGHIJKLMNOP')),
    );
  });

  it('deny / not_me never sign a number (even if one is passed)', () => {
    expect(challengeResponseMessage(id, 'deny', '47', '1', 'n')).toBe(
      [CHALLENGE_PREFIX, id, 'deny', '', '1', 'n'].join('\n'),
    );
  });

  it('a software-key signature over it verifies with the backend verifier', async () => {
    const keys = new SoftwareDeviceKey('tee');
    const { publicKey } = await keys.generateKey();
    const message = challengeResponseMessage(id, 'approve', '47', '1765000000', 'nonce_ABCDEFGHIJKLMNOP');
    const signature = await keys.sign(utf8ToBase64(message), 'x');
    expect(
      verifyP256Signature(
        backendKey(publicKey),
        backendChallengeResponseMessage(id, 'approve', '47', '1765000000', 'nonce_ABCDEFGHIJKLMNOP'),
        signature,
      ),
    ).toBe(true);
    expect(
      verifyP256Signature(
        backendKey(publicKey),
        backendChallengeResponseMessage(id, 'approve', '48', '1765000000', 'nonce_ABCDEFGHIJKLMNOP'),
        signature,
      ),
    ).toBe(false);
  });
});
