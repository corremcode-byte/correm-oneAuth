/**
 * Backup passphrase rules + strength meter (doc 9.8 "passphrase strength
 * meter + minimum length"). The backup ciphertext could be attacked offline
 * after a server breach, so the bar is higher than for the account password:
 * at least 14 characters AND an estimated strength of "good" (score >= 3).
 * The estimate is deliberately conservative (character pool x length, with
 * penalties for repeats, sequences, personal and service words). Runs only
 * on the phone; the passphrase is never stored or sent.
 */
export const PASSPHRASE_MIN = 14;
export const PASSPHRASE_MAX = 256;
export const PASSPHRASE_MIN_SCORE = 3;

export type StrengthScore = 0 | 1 | 2 | 3 | 4;

export interface PassphraseStrength {
  score: StrengthScore;
  label: 'Too short' | 'Very weak' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  /** Rough guess-resistance in bits (for tests / UAT notes, not shown). */
  bits: number;
  /** Short tips, most useful first. */
  tips: string[];
  acceptable: boolean;
}

const SERVICE_WORDS = [
  'correm',
  'oneauth',
  'password',
  'passphrase',
  'backup',
  'qwerty',
  'letmein',
];

function poolSize(value: string): number {
  let pool = 0;
  if (/[a-z]/.test(value)) pool += 26;
  if (/[A-Z]/.test(value)) pool += 26;
  if (/[0-9]/.test(value)) pool += 10;
  if (/[^A-Za-z0-9]/.test(value)) pool += 33;
  // Non-ASCII letters (any language) add a lot of possibilities.
  if (/[^\u0000-\u007f]/.test(value)) pool += 50;
  return Math.max(pool, 1);
}

/** Collapses runs like "aaaa" and "abcd"/"4321" to a single character. */
function effectiveLength(value: string): number {
  const chars = [...value.toLowerCase()];
  let length = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const prev = i > 0 ? chars[i - 1]!.codePointAt(0)! : NaN;
    const cur = chars[i]!.codePointAt(0)!;
    const prev2 = i > 1 ? chars[i - 2]!.codePointAt(0)! : NaN;
    const repeat = cur === prev;
    const sequence = Math.abs(cur - prev) === 1 && cur - prev === prev - prev2;
    if (!repeat && !sequence) length += 1;
  }
  return length;
}

export function passphraseStrength(
  passphrase: string,
  context: { email?: string | null; name?: string | null } = {},
): PassphraseStrength {
  const length = [...passphrase].length;
  const tips: string[] = [];
  if (length < PASSPHRASE_MIN) {
    return {
      score: 0,
      label: 'Too short',
      bits: 0,
      tips: [
        `Use at least ${PASSPHRASE_MIN} characters. Four or more random words work well.`,
      ],
      acceptable: false,
    };
  }
  if (length > PASSPHRASE_MAX) {
    return {
      score: 0,
      label: 'Too short',
      bits: 0,
      tips: [`Use at most ${PASSPHRASE_MAX} characters.`],
      acceptable: false,
    };
  }

  const lower = passphrase.toLowerCase();
  let bits = effectiveLength(passphrase) * Math.log2(poolSize(passphrase));

  const personal = [
    ...SERVICE_WORDS,
    ...(context.email
      ? context.email
          .toLowerCase()
          .split('@')[0]!
          .split(/[^a-z0-9]+/)
      : []),
    ...(context.name ? context.name.toLowerCase().split(/\s+/) : []),
  ].filter((w) => w.length >= 4);
  const found = personal.filter((w) => lower.includes(w));
  if (found.length > 0) {
    // Each known word is worth ~1 guess instead of length x pool.
    for (const word of found) bits -= word.length * Math.log2(poolSize(word));
    tips.push('Avoid your name, email and words like "password" or "OneAuth".');
  }
  if (effectiveLength(passphrase) < length * 0.75) {
    tips.push('Avoid repeated characters and sequences like "aaaa" or "1234".');
  }
  const words = passphrase
    .trim()
    .split(/[\s\-_.]+/)
    .filter((w) => w.length > 0);
  if (words.length < 4 && bits < 80) tips.push('Add another unusual word.');

  bits = Math.max(0, Math.round(bits));
  const score: StrengthScore =
    bits < 35 ? 1 : bits < 50 ? 2 : bits < 70 ? 3 : 4;
  const label = (['Very weak', 'Very weak', 'Weak', 'Good', 'Strong'] as const)[
    score
  ];
  return {
    score,
    label: score === 2 && bits >= 45 ? 'Fair' : label,
    bits,
    tips,
    acceptable: score >= PASSPHRASE_MIN_SCORE,
  };
}

/** Form validation for the enable / change passphrase screens. */
export function validateNewPassphrase(
  passphrase: string,
  confirm: string,
  context: { email?: string | null; name?: string | null } = {},
): { passphrase: string | null; confirm: string | null } {
  const strength = passphraseStrength(passphrase, context);
  return {
    passphrase: strength.acceptable
      ? null
      : (strength.tips[0] ?? 'Choose a stronger backup passphrase.'),
    confirm:
      confirm.length === 0
        ? 'Type the passphrase again.'
        : confirm !== passphrase
          ? 'The passphrases do not match.'
          : null,
  };
}
