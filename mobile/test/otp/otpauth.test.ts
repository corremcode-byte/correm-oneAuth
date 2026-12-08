/**
 * @jest-environment node
 */
import {
  MAX_URI_LENGTH,
  parseOtpauthUri,
  validateManualEntry,
  type ManualEntryFields,
  type OtpParseErrorCode,
} from '../../src/otp/otpauth';

const SECRET = 'JBSWY3DPEHPK3PXP';

function ok(uri: string) {
  const result = parseOtpauthUri(uri);
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result.account;
}

describe('parseOtpauthUri — valid', () => {
  it("Google's Key URI example", () => {
    expect(ok(`otpauth://totp/Example:alice@google.com?secret=${SECRET}&issuer=Example`)).toEqual({
      type: 'totp',
      issuer: 'Example',
      accountName: 'alice@google.com',
      secret: SECRET,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
    });
  });

  it('full parameter set, case-insensitive scheme/type/algorithm', () => {
    expect(
      ok(`OTPAUTH://TOTP/ACME%20Co:john.doe@email.com?secret=${SECRET}&issuer=ACME%20Co&algorithm=sha256&digits=8&period=60`),
    ).toMatchObject({ issuer: 'ACME Co', accountName: 'john.doe@email.com', algorithm: 'SHA256', digits: 8, period: 60 });
  });

  it('SHA512 and the "SHA-512" spelling', () => {
    expect(ok(`otpauth://totp/a?secret=${SECRET}&algorithm=SHA-512`).algorithm).toBe('SHA512');
  });

  it('secret: lowercase, spaces (%20) and correct padding are normalised', () => {
    expect(ok('otpauth://totp/a?secret=jbsw%20y3dp%20ehpk%203pxp').secret).toBe(SECRET);
    expect(ok('otpauth://totp/a?secret=NBSWY3DPEB3W64TMMQ======&issuer=x').secret).toBe('NBSWY3DPEB3W64TMMQ');
  });

  it('label without issuer prefix uses the issuer parameter', () => {
    expect(ok(`otpauth://totp/alice@x.com?secret=${SECRET}&issuer=GitHub`)).toMatchObject({ issuer: 'GitHub', accountName: 'alice@x.com' });
  });

  it('label prefix is used when there is no issuer parameter; %3A colon and spaces after it', () => {
    expect(ok(`otpauth://totp/Amazon%20Web%20Services%3A%20root@acme.io?secret=${SECRET}`)).toMatchObject({
      issuer: 'Amazon Web Services',
      accountName: 'root@acme.io',
    });
  });

  it('issuer parameter wins over a different label prefix', () => {
    expect(ok(`otpauth://totp/Old:bob?secret=${SECRET}&issuer=New`).issuer).toBe('New');
  });

  it('no issuer at all is allowed', () => {
    expect(ok(`otpauth://totp/bob?secret=${SECRET}`)).toMatchObject({ issuer: '', accountName: 'bob' });
  });

  it('"+" in a query value is a space; in the label path it is literal', () => {
    expect(ok(`otpauth://totp/a+b?secret=${SECRET}&issuer=Acme+Corp`)).toMatchObject({ issuer: 'Acme Corp', accountName: 'a+b' });
  });

  it('unicode labels (percent-encoded UTF-8)', () => {
    expect(ok(`otpauth://totp/%E0%A4%B0%E0%A4%BE%E0%A4%B9%E0%A5%81%E0%A4%B2?secret=${SECRET}&issuer=Correm`).accountName).toBe('राहुल');
  });

  it('HOTP with counter; TOTP ignores counter; HOTP ignores period', () => {
    expect(ok(`otpauth://hotp/a?secret=${SECRET}&counter=42&period=999`)).toMatchObject({ type: 'hotp', counter: 42, period: 30 });
    expect(ok(`otpauth://totp/a?secret=${SECRET}&counter=abc`).counter).toBe(0);
  });

  it('unknown parameters (image, color) and a #fragment are ignored', () => {
    expect(ok(`otpauth://totp/a?secret=${SECRET}&image=https%3A%2F%2Fx.test%2Fi.png&color=red#frag`).secret).toBe(SECRET);
  });

  it('surrounding whitespace is trimmed', () => {
    expect(ok(`  otpauth://totp/a?secret=${SECRET}\n`).accountName).toBe('a');
  });

  it.each([15, 120])('period boundary %i', (p) => {
    expect(ok(`otpauth://totp/a?secret=${SECRET}&period=${p}`).period).toBe(p);
  });
});

describe('parseOtpauthUri — invalid / malicious', () => {
  const cases: [string, string, OtpParseErrorCode][] = [
    ['javascript: URL', 'javascript:alert(1)//otpauth://totp/a?secret=JBSWY3DPEHPK3PXP', 'not_otpauth'],
    ['http URL', 'https://evil.test/otpauth://totp/a?secret=JBSWY3DPEHPK3PXP', 'not_otpauth'],
    ['plain text', 'hello world', 'not_otpauth'],
    ['empty', '', 'not_otpauth'],
    ['otpauth-migration (Google export) is not a key URI', 'otpauth-migration://offline?data=abc', 'not_otpauth'],
    ['no path', 'otpauth://totp?secret=JBSWY3DPEHPK3PXP', 'malformed'],
    ['unknown type', `otpauth://steam/a?secret=${SECRET}`, 'unsupported_type'],
    ['empty type', `otpauth:///a?secret=${SECRET}`, 'unsupported_type'],
    ['missing secret', 'otpauth://totp/a?issuer=x', 'missing_secret'],
    ['empty secret', 'otpauth://totp/a?secret=', 'missing_secret'],
    ['base32 digit 1', 'otpauth://totp/a?secret=JBSWY3DPEHPK3PX1', 'invalid_secret'],
    ['base32 digit 0 / 8', 'otpauth://totp/a?secret=0BSWY3DPEHPK3PX8', 'invalid_secret'],
    ['wrong padding', 'otpauth://totp/a?secret=JBSWY3DPEHPK3PXP=', 'invalid_secret'],
    ['too short (< 80 bits)', 'otpauth://totp/a?secret=JBSWY3DP', 'secret_too_short'],
    ['too long (> 1024 bits)', `otpauth://totp/a?secret=${'A'.repeat(210)}`, 'secret_too_long'],
    ['algorithm MD5', `otpauth://totp/a?secret=${SECRET}&algorithm=MD5`, 'invalid_algorithm'],
    ['digits 7', `otpauth://totp/a?secret=${SECRET}&digits=7`, 'invalid_digits'],
    ['digits 06', `otpauth://totp/a?secret=${SECRET}&digits=06`, 'invalid_digits'],
    ['period 14', `otpauth://totp/a?secret=${SECRET}&period=14`, 'invalid_period'],
    ['period 121', `otpauth://totp/a?secret=${SECRET}&period=121`, 'invalid_period'],
    ['period 30s', `otpauth://totp/a?secret=${SECRET}&period=30s`, 'invalid_period'],
    ['period -30', `otpauth://totp/a?secret=${SECRET}&period=-30`, 'invalid_period'],
    ['hotp without counter', `otpauth://hotp/a?secret=${SECRET}`, 'missing_counter'],
    ['hotp negative counter', `otpauth://hotp/a?secret=${SECRET}&counter=-1`, 'invalid_counter'],
    ['hotp counter 1e3', `otpauth://hotp/a?secret=${SECRET}&counter=1e3`, 'invalid_counter'],
    ['hotp counter > 2^53', `otpauth://hotp/a?secret=${SECRET}&counter=9999999999999999`, 'invalid_counter'],
    ['duplicate secret', `otpauth://totp/a?secret=${SECRET}&secret=AAAAAAAAAAAAAAAA`, 'duplicate_parameter'],
    ['duplicate issuer (case-insensitive key)', `otpauth://totp/a?secret=${SECRET}&issuer=a&ISSUER=b`, 'duplicate_parameter'],
    ['missing account name', `otpauth://totp/Issuer:?secret=${SECRET}`, 'missing_account'],
    ['empty label', `otpauth://totp/?secret=${SECRET}`, 'missing_account'],
    ['control character in label', `otpauth://totp/a%00b?secret=${SECRET}`, 'invalid_label'],
    ['newline in issuer', `otpauth://totp/a?secret=${SECRET}&issuer=Bank%0AEvil`, 'invalid_label'],
    ['bidi override (spoofing)', `otpauth://totp/%E2%80%AEmoc.lagap?secret=${SECRET}`, 'invalid_label'],
    ['issuer too long', `otpauth://totp/a?secret=${SECRET}&issuer=${'x'.repeat(65)}`, 'label_too_long'],
    ['account too long', `otpauth://totp/${'y'.repeat(129)}?secret=${SECRET}`, 'label_too_long'],
    ['broken percent-encoding', `otpauth://totp/a%E0%A4?secret=${SECRET}`, 'malformed'],
    ['broken percent in query', `otpauth://totp/a?secret=${SECRET}&issuer=%ZZ`, 'malformed'],
    ['URI too long', `otpauth://totp/a?secret=${SECRET}&x=${'a'.repeat(MAX_URI_LENGTH)}`, 'too_long'],
  ];
  it.each(cases)('%s', (_name, uri, code) => {
    const result = parseOtpauthUri(uri);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(code);
      expect(result.error.message.length).toBeGreaterThan(0);
    }
  });

  it('error messages never contain the secret', () => {
    const result = parseOtpauthUri(`otpauth://totp/a?secret=${SECRET}&digits=7`);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });
});

describe('validateManualEntry', () => {
  const base: ManualEntryFields = {
    issuer: ' GitHub ',
    accountName: ' alice ',
    secret: 'jbsw y3dp ehpk 3pxp',
    type: 'totp',
    algorithm: 'SHA1',
    digits: 6,
    period: '',
    counter: '',
  };

  it('valid entry with defaults', () => {
    expect(validateManualEntry(base)).toEqual({
      ok: true,
      account: { type: 'totp', issuer: 'GitHub', accountName: 'alice', secret: SECRET, algorithm: 'SHA1', digits: 6, period: 30, counter: 0 },
    });
  });

  it('HOTP with an empty counter starts at 0', () => {
    const r = validateManualEntry({ ...base, type: 'hotp' });
    expect(r.ok && r.account.counter).toBe(0);
  });

  it('reports every invalid field at once', () => {
    const r = validateManualEntry({ ...base, accountName: '  ', secret: 'abc1', period: '5' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.errors).sort()).toEqual(['accountName', 'period', 'secret']);
    }
  });

  it('invalid counter for HOTP', () => {
    const r = validateManualEntry({ ...base, type: 'hotp', counter: '-3' });
    expect(!r.ok && r.errors.counter).toBeTruthy();
  });

  it('missing secret', () => {
    const r = validateManualEntry({ ...base, secret: '   ' });
    expect(!r.ok && r.errors.secret).toBe('The secret key is missing.');
  });
});
