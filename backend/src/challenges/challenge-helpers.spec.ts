import { pushTokenSchema } from '../devices/devices.schemas.js';
import { describeLocation, describeUserAgent } from './challenge-context.js';
import {
  type Challenge,
  challengeResponseMessage,
  effectiveStatus,
  toView,
} from './challenge.types.js';
import {
  challengeResponseSchema,
  challengeTokenSchema,
} from './challenges.schemas.js';

describe('describeUserAgent', () => {
  it.each([
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
      'Chrome on Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0',
      'Edge on Windows',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      'Safari on macOS',
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
      'Firefox on Linux',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
      'Safari on iOS',
    ],
    ['OneAuth/1.2.0 (android; Pixel 9)', 'OneAuth app on Android (Pixel 9)'],
    ['OneAuth/1.2.0 (ios; iPhone16,2)', 'OneAuth app on iOS (iPhone16,2)'],
    ['OneAuth/1.0.0 (android; <script>)', 'OneAuth app on Android (script)'],
    ['okhttp/4.12.0', 'Unknown browser'],
    ['curl/8.0 (Linux)', 'Unknown browser on Linux'],
    [null, 'Unknown browser'],
  ])('%s -> %s', (ua, expected) => {
    expect(describeUserAgent(ua)).toBe(expected);
  });
});

describe('describeLocation (best effort, never a guess)', () => {
  it.each([
    ['10.1.2.3', 'Local network'],
    ['192.168.1.5', 'Local network'],
    ['172.20.0.1', 'Local network'],
    ['127.0.0.1', 'Local network'],
    ['::1', 'Local network'],
    ['::ffff:192.168.0.2', 'Local network'],
    ['fd00::1', 'Local network'],
    ['203.0.113.9', 'Unknown location'],
    ['172.32.0.1', 'Unknown location'],
    ['2001:db8::1', 'Unknown location'],
    ['not-an-ip', 'Unknown location'],
    [null, 'Unknown location'],
  ])('%s -> %s', (ip, expected) => {
    expect(describeLocation(ip)).toBe(expected);
  });
});

describe('challenge types', () => {
  const base: Challenge = {
    id: 'c1',
    userId: 'u1',
    type: 'generic',
    requestingApplication: 'oneauth-admin',
    number: '47',
    context: {
      ip: null,
      location: 'Unknown location',
      userAgent: 'ua',
      browser: 'b',
    },
    status: 'pending',
    createdAt: 1_000_000,
    expiresAt: 1_120_000,
    attempts: 1,
    maxAttempts: 3,
    answeredByDeviceId: null,
    answeredAt: null,
    ticketIssued: false,
  };

  it('effectiveStatus: pending turns expired at expiresAt; final states stay', () => {
    expect(effectiveStatus(base, 1_119_999)).toBe('pending');
    expect(effectiveStatus(base, 1_120_000)).toBe('expired');
    expect(effectiveStatus({ ...base, status: 'approved' }, 9e15)).toBe(
      'approved',
    );
  });

  it('toView never exposes the number or the raw user agent', () => {
    const view = toView(base, 1_060_000);
    expect(view).toEqual({
      id: 'c1',
      type: 'generic',
      requestingApplication: 'oneauth-admin',
      status: 'pending',
      context: { ip: null, location: 'Unknown location', browser: 'b' },
      createdAt: new Date(1_000_000).toISOString(),
      expiresAt: new Date(1_120_000).toISOString(),
      expiresIn: 60,
      remainingAttempts: 2,
    });
    expect(JSON.stringify(view)).not.toContain('47');
  });

  it('response message is the documented canonical string', () => {
    expect(
      challengeResponseMessage(
        'c1',
        'approve',
        '47',
        '1765190000',
        'n0nce',
      ).toString(),
    ).toBe('ONEAUTH-CHALLENGE-V1\nc1\napprove\n47\n1765190000\nn0nce');
    expect(
      challengeResponseMessage('c1', 'deny', '', '1', 'n').toString(),
    ).toBe('ONEAUTH-CHALLENGE-V1\nc1\ndeny\n\n1\nn');
  });
});

describe('request schemas', () => {
  const sig = 'A'.repeat(88);
  it.each([
    [{ decision: 'approve', number: '47', signature: sig }, true],
    [{ decision: 'deny', signature: sig }, true],
    [{ decision: 'not_me', signature: sig }, true],
    [{ decision: 'approve', signature: sig }, false],
    [{ decision: 'approve', number: '7', signature: sig }, false],
    [{ decision: 'approve', number: '123', signature: sig }, false],
    [{ decision: 'approve', number: 47, signature: sig }, false],
    [{ decision: 'maybe', signature: sig }, false],
    [{ decision: 'deny', signature: 'short' }, false],
    [{ decision: 'deny', signature: sig, extra: 1 }, false],
    [{}, false],
  ])('challenge response %j -> valid=%s', (body, valid) => {
    expect(challengeResponseSchema.safeParse(body).success).toBe(valid);
  });

  it('challenge token: 43 base64url chars only', () => {
    expect(challengeTokenSchema.safeParse('a'.repeat(43)).success).toBe(true);
    expect(challengeTokenSchema.safeParse('a'.repeat(42)).success).toBe(false);
    expect(challengeTokenSchema.safeParse('a'.repeat(42) + '/').success).toBe(
      false,
    );
  });

  it.each([
    [{ pushProvider: 'fcm', pushToken: 'x'.repeat(150) }, true],
    [{ pushProvider: 'apns', pushToken: 'ab'.repeat(32) }, true],
    [{ pushProvider: null, pushToken: null }, true],
    [{ pushProvider: 'fcm', pushToken: null }, false],
    [{ pushProvider: null, pushToken: 'x'.repeat(20) }, false],
    [{ pushProvider: 'webpush', pushToken: 'x'.repeat(20) }, false],
    [{ pushProvider: 'fcm', pushToken: 'short' }, false],
    [{ pushProvider: 'fcm', pushToken: 'x'.repeat(4097) }, false],
    [{ pushToken: 'x'.repeat(20) }, false],
    [{}, false],
  ])('push token %j -> valid=%s', (body, valid) => {
    expect(pushTokenSchema.safeParse(body).success).toBe(valid);
  });
});
