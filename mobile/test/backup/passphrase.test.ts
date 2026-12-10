import {
  PASSPHRASE_MIN,
  passphraseStrength,
  validateNewPassphrase,
} from '../../src/features/backup/passphrase';

describe('backup passphrase strength meter', () => {
  it.each([
    ['', 'Too short'],
    ['short words', 'Too short'],
    ['a'.repeat(PASSPHRASE_MIN - 1), 'Too short'],
  ])('%j is too short', (value, label) => {
    const s = passphraseStrength(value);
    expect(s.label).toBe(label);
    expect(s.acceptable).toBe(false);
    expect(s.tips[0]).toMatch(/at least 14 characters/);
  });

  it.each([
    'aaaaaaaaaaaaaaaaaaaa',
    'abcdefghijklmnopqrst',
    '12345678901234567890',
    'oneauthpassword1',
  ])('%j is weak (repeats / sequences / service words)', (value) => {
    const s = passphraseStrength(value);
    expect(s.acceptable).toBe(false);
    expect(s.score).toBeLessThan(3);
  });

  it('personal info lowers the score and gives a tip', () => {
    const plain = passphraseStrength('meadow alice copper');
    const personal = passphraseStrength('meadow alice copper', {
      email: 'alice@example.com',
    });
    expect(personal.bits).toBeLessThan(plain.bits);
    expect(personal.tips.join(' ')).toMatch(/name, email/);
  });

  it.each([
    'violet harbor lantern 93',
    'Quiet-Meadow-Copper-57!',
    'correct horse battery staple',
    'मेरा गुप्त वाक्यांश लंबा है',
  ])('%j is acceptable', (value) => {
    const s = passphraseStrength(value);
    expect(s.acceptable).toBe(true);
    expect(['Good', 'Strong']).toContain(s.label);
  });

  it('more length -> never a lower score', () => {
    const a = passphraseStrength('violet harbor lantern');
    const b = passphraseStrength('violet harbor lantern 93 river');
    expect(b.score).toBeGreaterThanOrEqual(a.score);
  });

  it('validateNewPassphrase: weak, empty confirm, mismatch, ok', () => {
    expect(validateNewPassphrase('short', '')).toEqual({
      passphrase: expect.stringMatching(/at least 14/),
      confirm: 'Type the passphrase again.',
    });
    expect(
      validateNewPassphrase(
        'violet harbor lantern 93',
        'violet harbor lantern 94',
      ).confirm,
    ).toBe('The passphrases do not match.');
    expect(
      validateNewPassphrase(
        'violet harbor lantern 93',
        'violet harbor lantern 93',
      ),
    ).toEqual({
      passphrase: null,
      confirm: null,
    });
  });
});
