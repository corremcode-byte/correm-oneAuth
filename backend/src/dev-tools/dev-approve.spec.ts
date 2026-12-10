import { createPublicKey } from 'node:crypto';
import { challengeResponseMessage } from '../challenges/challenge.types.js';
import { sha256 } from '../common/crypto.js';
import {
  signedRequestMessage,
  verifyP256Signature,
} from '../devices/public-key.js';
import {
  assertDevelopment,
  challengeAnswer,
  decisionFrom,
  DevApproveError,
  enrollmentRows,
  newSoftwareKey,
  parseArgs,
  pickChallenge,
  signedRequestHeaders,
  validNumber,
} from './dev-approve.js';

describe('dev-approve (development-only software phone)', () => {
  it.each([['production'], ['test'], [undefined], ['']])(
    'refuses NODE_ENV=%j',
    (env) => {
      expect(() => assertDevelopment(env)).toThrow(DevApproveError);
    },
  );

  it('runs in development', () => {
    expect(() => assertDevelopment('development')).not.toThrow();
  });

  const key = newSoftwareKey();
  const state = { deviceId: 'dev-1', privateKeyPem: key.privateKeyPem };
  const publicKey = createPublicKey({
    key: Buffer.from(key.spki, 'base64'),
    format: 'der',
    type: 'spki',
  });

  it('signed request headers verify with the backend verifier', () => {
    const h = signedRequestHeaders(state, 'POST', '/auth/refresh');
    const message = signedRequestMessage(
      'POST',
      '/auth/refresh',
      h['X-OneAuth-Timestamp'] as string,
      h['X-OneAuth-Nonce'] as string,
    );
    expect(
      verifyP256Signature(
        publicKey,
        message,
        h['X-OneAuth-Signature'] as string,
      ),
    ).toBe(true);
  });

  it('challenge answer: approve signs the number; deny signs an empty number and sends none', () => {
    const approve = challengeAnswer(state, 'c-1', 'approve', '47');
    expect(approve.body.number).toBe('47');
    expect(
      verifyP256Signature(
        publicKey,
        challengeResponseMessage(
          'c-1',
          'approve',
          '47',
          approve.headers['X-OneAuth-Timestamp'] as string,
          approve.headers['X-OneAuth-Nonce'] as string,
        ),
        approve.body.signature as string,
      ),
    ).toBe(true);
    const deny = challengeAnswer(state, 'c-1', 'deny', '47');
    expect(deny.body).not.toHaveProperty('number');
    expect(
      verifyP256Signature(
        publicKey,
        challengeResponseMessage(
          'c-1',
          'deny',
          '',
          deny.headers['X-OneAuth-Timestamp'] as string,
          deny.headers['X-OneAuth-Nonce'] as string,
        ),
        deny.body.signature as string,
      ),
    ).toBe(true);
    expect(deny.headers).not.toHaveProperty('X-OneAuth-Signature');
  });

  it('enrollment rows: software key level, only the refresh token hash stored', () => {
    const rows = enrollmentRows({
      userId: 'u-1',
      spki: key.spki,
      now: 1_765_000_000_000,
    });
    expect(rows.device).toMatchObject({
      userId: 'u-1',
      keyHardwareLevel: 'software',
      publicKey: key.spki,
      platform: 'android',
    });
    expect(rows.refresh).toMatchObject({
      tokenHash: sha256(rows.refreshToken),
      deviceId: rows.device.id,
      userId: 'u-1',
    });
    expect(JSON.stringify(rows.refresh)).not.toContain(rows.refreshToken);
  });

  it('picks the newest pending request (or by id); none -> clear error', () => {
    const list = [
      {
        id: 'a',
        type: 'login_admin',
        requestingApplication: 'oneauth-admin',
        createdAt: '2026-12-09T10:00:00Z',
        expiresIn: 60,
        context: { browser: 'x', ip: null },
      },
      {
        id: 'b',
        type: 'generic',
        requestingApplication: 'oneauth-admin',
        createdAt: '2026-12-09T10:01:00Z',
        expiresIn: 90,
        context: { browser: 'x', ip: null },
      },
    ];
    expect(pickChallenge(list).id).toBe('b');
    expect(pickChallenge(list, 'a').id).toBe('a');
    expect(() => pickChallenge([], undefined)).toThrow(/No pending request/);
    expect(() => pickChallenge(list, 'zzz')).toThrow(/zzz/);
  });

  it('argument parsing, decision and number validation', () => {
    expect(parseArgs(['approve', '--number', '42', '--auto'])).toEqual({
      command: 'approve',
      options: { number: '42', auto: true },
    });
    expect(parseArgs([])).toEqual({ command: 'help', options: {} });
    expect(decisionFrom({ deny: true })).toBe('deny');
    expect(decisionFrom({ 'not-me': true })).toBe('not_me');
    expect(decisionFrom({})).toBe('approve');
    expect(validNumber(' 07 ')).toBe('07');
    for (const bad of ['7', '123', 'ab', null, undefined]) {
      expect(() => validNumber(bad)).toThrow(DevApproveError);
    }
  });
});
