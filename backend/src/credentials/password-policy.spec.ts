import {
  DEFAULT_POLICIES,
  type PasswordPolicy,
} from '../policies/policy.schema.js';
import {
  checkPassword,
  type PasswordContext,
  type PasswordRule,
} from './password-policy.js';

const POLICY: PasswordPolicy = DEFAULT_POLICIES.passwordPolicy; // min 12, max 128, blocklist on

function rules(
  password: string,
  context: PasswordContext = {},
  policy: PasswordPolicy = POLICY,
): PasswordRule[] {
  return checkPassword(password, policy, context).map(
    (problem) => problem.rule,
  );
}

/** Non-sequential, non-common filler of an exact code-point length. */
function filler(length: number): string {
  return 'zebra-copper-lantern-mosaic-'
    .repeat(Math.ceil(length / 28) + 1)
    .slice(0, length);
}

describe('checkPassword', () => {
  describe('acceptable passwords', () => {
    it('accepts a long random passphrase', () => {
      expect(checkPassword('Tz9-kq2-Vb7w-Lm4p', POLICY)).toEqual([]);
    });

    it('has no composition rules: an all-lowercase passphrase passes', () => {
      expect(rules('purple elephant dancing quietly')).toEqual([]);
    });

    it('accepts a passphrase made only of letters and spaces', () => {
      expect(rules('correct horse battery staple')).toEqual([]);
    });

    it('accepts non-Latin scripts', () => {
      expect(rules('मेरा पासवर्ड बहुत लंबा है')).toEqual([]);
    });
  });

  describe('length', () => {
    it('rejects 11 characters as too_short with the policy minimum in the message', () => {
      const problems = checkPassword(filler(11), POLICY);
      expect(problems).toEqual([
        { rule: 'too_short', message: 'Use at least 12 characters.' },
      ]);
    });

    it('accepts exactly the minimum (12)', () => {
      expect(rules(filler(12))).toEqual([]);
    });

    it('accepts exactly the maximum (128)', () => {
      expect(rules(filler(128))).toEqual([]);
    });

    it('rejects 129 characters as too_long', () => {
      const problems = checkPassword(filler(129), POLICY);
      expect(problems).toEqual([
        { rule: 'too_long', message: 'Use at most 128 characters.' },
      ]);
    });

    it('rejects the empty string as too_short', () => {
      expect(rules('')).toEqual(['too_short']);
    });

    it('counts code points, not UTF-16 units: 11 emoji are too short', () => {
      const elevenEmoji = '😀😁😂🤣😃😄😅😆😉😊😋';
      expect(elevenEmoji.length).toBe(22); // UTF-16 units
      expect(rules(elevenEmoji)).toEqual(['too_short']);
    });

    it('accepts 12 distinct emoji (12 code points)', () => {
      expect(rules('😀😁😂🤣😃😄😅😆😉😊😋😎')).toEqual([]);
    });

    it('counts length after NFKC normalisation ("ﬁ" ligature = 2 characters)', () => {
      const raw = 'ﬁzebra-copp'; // 11 code points raw, 12 after NFKC
      expect([...raw]).toHaveLength(11);
      expect(rules(raw)).toEqual([]);
    });

    it('uses the minimum from the policy', () => {
      const strict: PasswordPolicy = { ...POLICY, minLength: 16 };
      expect(rules(filler(15), {}, strict)).toEqual(['too_short']);
      expect(rules(filler(16), {}, strict)).toEqual([]);
    });

    it('uses the maximum from the policy', () => {
      const tight: PasswordPolicy = { ...POLICY, maxLength: 64 };
      expect(rules(filler(64), {}, tight)).toEqual([]);
      expect(rules(filler(65), {}, tight)).toEqual(['too_long']);
    });

    it('stops at length problems (no other rules reported for a short common password)', () => {
      expect(rules('password')).toEqual(['too_short']);
    });
  });

  describe('common passwords', () => {
    it.each(['password1234', 'iloveyou1234', 'administrator', 'basketball12'])(
      'rejects %s (exact list entry)',
      (password) => {
        expect(rules(password)).toContain('common_password');
      },
    );

    it.each(['PASSWORD1234', 'Administrator', 'ILoveYou1234'])(
      'is case-insensitive: rejects %s',
      (password) => {
        expect(rules(password)).toContain('common_password');
      },
    );

    it.each(['Password123!', '!!dragon2024', '2024sunshine', '##football##'])(
      'rejects %s (digits/symbols stripped from the edges)',
      (password) => {
        expect(rules(password)).toContain('common_password');
      },
    );

    it.each([
      'P@ssw0rd2025',
      'p@ssw0rd!!!!',
      'footb@ll####',
      'b@sketb@ll99',
      'Sunsh1ne2024',
    ])('rejects leet variant %s', (password) => {
      expect(rules(password)).toContain('common_password');
    });

    // Regression (fixed): password-policy.ts:56-58 - leet substitution is applied to the WHOLE
    // string before stripping the edges, so trailing digits/symbols that are
    // also leet characters (0->o, 2 stays, 4->a, 5->s, !->i) turn into letters
    // and are no longer stripped. "footb@ll2024" becomes "football2o2a" and is
    // not detected, although "footb@ll####" and "football2024" both are.
    it.each(['footb@ll2024', 'Dr@g0n2025!!'])(
      'rejects leet variant with a digit suffix %s',
      (password) => {
        expect(rules(password)).toContain('common_password');
      },
    );

    it('does not strip when the remaining base is shorter than 4 letters', () => {
      // "abc" is in the list, but "123abc456789" must not match via a 3-letter base.
      expect(rules('123abc456789')).not.toContain('common_password');
    });

    it('can be disabled by the policy (blocklist: false)', () => {
      const noBlocklist: PasswordPolicy = { ...POLICY, blocklist: false };
      expect(rules('password1234', {}, noBlocklist)).toEqual([]);
      expect(rules('Password123!', {}, noBlocklist)).toEqual([]);
    });

    it('gives a human message for the rule', () => {
      const [problem] = checkPassword('password1234', POLICY);
      expect(problem).toEqual({
        rule: 'common_password',
        message: 'This password is too common. Choose a less predictable one.',
      });
    });
  });

  describe('repetitive or sequential', () => {
    it.each(['aaaaaaaaaaaa', 'abababababab', 'abcabcabcabc', '!!!!!!!!!!!!'])(
      'rejects %s (fewer than 4 distinct characters)',
      (password) => {
        expect(rules(password, {}, { ...POLICY, blocklist: false })).toContain(
          'repetitive_or_sequential',
        );
      },
    );

    it.each([
      ['alphabet', 'abcdefghijkl'],
      ['alphabet wrapping', 'uvwxyzabcdef'],
      ['alphabet backwards', 'zyxwvutsrqpo'],
      ['digits wrapping', '123456789012'],
      ['digits backwards', '987654321098'],
      ['keyboard row', 'qwertyuiopas'],
      ['keyboard rows continued', 'asdfghjklzxc'],
      ['keyboard backwards', 'lkjhgfdsapoi'],
      ['keyboard columns', '1qaz2wsx3edc'],
      ['upper case sequence', 'ABCDEFGHIJKL'],
    ])('rejects a %s run (%s)', (_label, password) => {
      expect(rules(password, {}, { ...POLICY, blocklist: false })).toContain(
        'repetitive_or_sequential',
      );
    });

    it('accepts a password that only contains a sequence as a part', () => {
      expect(rules('abcd-zebra-lantern')).toEqual([]);
    });

    it('accepts a password with exactly 4 distinct characters that is not a sequence', () => {
      expect(
        rules('zqxjzqxjzqxj', {}, { ...POLICY, blocklist: false }),
      ).not.toContain('repetitive_or_sequential');
      expect(
        rules('zqxkzqxkzqxk', {}, { ...POLICY, blocklist: false }),
      ).toEqual([]);
    });
  });

  describe('personal / context information', () => {
    const context: PasswordContext = {
      email: 'Rahul.Sharma@AcmeCorp.com',
      name: 'Priya Natarajan',
    };

    it.each([
      ['email local part', 'rahul2024!!!'],
      ['email local part (second word)', 'Sharma@2024#'],
      ['email local part (both words)', 'rahulsharma99'],
      ['email domain', 'acmecorp2024!'],
      ['name', 'Natarajan@2024'],
      ['first name', 'priya-1234567'],
    ])('rejects a password based on the %s (%s)', (_label, password) => {
      expect(rules(password, context)).toContain('contains_personal_info');
    });

    it.each(['correm@2024!!', 'OneAuth12345!', 'correm-oneauth'])(
      'rejects a password based on the service name (%s) even without context',
      (password) => {
        expect(rules(password)).toContain('contains_personal_info');
      },
    );

    it('accepts a password containing a personal word plus enough other letters', () => {
      expect(rules('rahul-zebra-copper', context)).toEqual([]);
      expect(rules('correm-zebra-lantern')).toEqual([]);
    });

    it('ignores context words shorter than 4 characters', () => {
      expect(rules('bob-zq-2024-!', { email: 'bob@x.io', name: 'Al' })).toEqual(
        [],
      );
    });

    it('handles a null email / name without throwing', () => {
      expect(rules(filler(20), { email: null, name: null })).toEqual([]);
    });

    it('gives a human message for the rule', () => {
      const problems = checkPassword('correm@2024!!', POLICY);
      expect(problems).toContainEqual({
        rule: 'contains_personal_info',
        message:
          'Do not base the password on your email, name or the service name.',
      });
    });
  });

  it('reports every broken rule at once', () => {
    expect(rules('aaaaaaaaaaaa')).toEqual([
      'common_password',
      'repetitive_or_sequential',
    ]);
  });

  it('never includes the password in any problem message', () => {
    const password = 'rahul2024!!!';
    const problems = checkPassword(password, POLICY, {
      email: 'rahul@acme.com',
    });
    expect(problems.length).toBeGreaterThan(0);
    expect(JSON.stringify(problems)).not.toContain(password);
  });
});
