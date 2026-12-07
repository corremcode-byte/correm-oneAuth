import type { PasswordPolicy } from '../policies/policy.schema.js';
import { commonPasswords } from './common-passwords.js';

/**
 * Password rules (doc 3.5 / 9.2, NIST SP 800-63B-4):
 * - length only (min from policy, default 12; at least 64 allowed),
 * - NO composition rules, NO forced rotation, paste allowed (client concern),
 * - reject common/compromised passwords (bundled list) and obvious variants,
 * - reject context-specific words (email name parts, service name),
 * - reject repetitive or sequential strings.
 * Pure function: reused by the API and by the seed script.
 */
export type PasswordRule =
  | 'too_short'
  | 'too_long'
  | 'common_password'
  | 'contains_personal_info'
  | 'repetitive_or_sequential';

export interface PasswordProblem {
  rule: PasswordRule;
  message: string;
}

export interface PasswordContext {
  email?: string | null;
  name?: string | null;
}

const SERVICE_WORDS = ['correm', 'oneauth'];
const SEQUENCES = [
  'abcdefghijklmnopqrstuvwxyz',
  '0123456789',
  'qwertyuiopasdfghjklzxcvbnm',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p',
];
const LEET: Record<string, string> = {
  '@': 'a',
  '4': 'a',
  '0': 'o',
  '1': 'i',
  '!': 'i',
  '3': 'e',
  $: 's',
  '5': 's',
  '7': 't',
};

function codePointLength(value: string): number {
  return [...value].length;
}

function stripEdges(value: string): string {
  return value.replace(/^[^a-z]+/, '').replace(/[^a-z]+$/, '');
}

function isCommon(lower: string): boolean {
  const list = commonPasswords();
  if (list.has(lower)) return true;
  // Variants: "Password123!", "!!dragon2024", "p@ssw0rd2025".
  const base = stripEdges(lower);
  if (base.length >= 4 && list.has(base)) return true;
  const unleetFn = (value: string): string =>
    [...value].map((char) => LEET[char] ?? char).join('');
  const unleet = unleetFn(lower);
  if (list.has(unleet)) return true;
  const unleetBase = stripEdges(unleet);
  if (unleetBase.length >= 4 && list.has(unleetBase)) return true;
  // Strip digit/symbol edges BEFORE un-leeting, otherwise a suffix like "2024"
  // turns into letters ("2o2a") and hides "footb@ll2024".
  // Letters bound the core, so leet characters inside it ("dr@g0n") survive.
  const core = lower.replace(/[^a-z]+$/, '').replace(/^[^a-z]+/, '');
  const baseUnleet = stripEdges(unleetFn(core));
  return baseUnleet.length >= 4 && list.has(baseUnleet);
}

function isRepetitiveOrSequential(lower: string): boolean {
  if (new Set(lower).size < 4) return true;
  // The whole password is one run of a keyboard / alphabet / digit sequence
  // (forwards or backwards, wrapping), e.g. "123456789012", "qwertyuiopas".
  return SEQUENCES.some((sequence) => {
    const forward = sequence.repeat(3);
    const backward = [...forward].reverse().join('');
    return forward.includes(lower) || backward.includes(lower);
  });
}

function contextWords(context: PasswordContext): string[] {
  const words = new Set(SERVICE_WORDS);
  const localPart = context.email?.split('@')[0]?.toLowerCase() ?? '';
  const domain =
    context.email?.split('@')[1]?.split('.')[0]?.toLowerCase() ?? '';
  for (const part of [
    ...localPart.split(/[^a-z0-9]+/),
    domain,
    ...(context.name?.toLowerCase().split(/\s+/) ?? []),
  ]) {
    if (part.length >= 4) words.add(part);
  }
  return [...words];
}

/** True if the password is basically context words plus a few digits/symbols. */
function isMostlyPersonal(lower: string, context: PasswordContext): boolean {
  const words = contextWords(context).filter((word) => lower.includes(word));
  if (words.length === 0) return false;
  let rest = lower;
  for (const word of words) rest = rest.split(word).join('');
  return rest.replace(/[^a-z]/g, '').length < 4;
}

export function checkPassword(
  password: string,
  policy: PasswordPolicy,
  context: PasswordContext = {},
): PasswordProblem[] {
  const normalized = password.normalize('NFKC');
  const length = codePointLength(normalized);
  const problems: PasswordProblem[] = [];

  if (length < policy.minLength) {
    problems.push({
      rule: 'too_short',
      message: `Use at least ${policy.minLength} characters.`,
    });
  }
  if (length > policy.maxLength) {
    problems.push({
      rule: 'too_long',
      message: `Use at most ${policy.maxLength} characters.`,
    });
  }
  if (problems.length > 0) return problems;

  const lower = normalized.toLowerCase();
  if (policy.blocklist && isCommon(lower)) {
    problems.push({
      rule: 'common_password',
      message: 'This password is too common. Choose a less predictable one.',
    });
  }
  if (isRepetitiveOrSequential(lower)) {
    problems.push({
      rule: 'repetitive_or_sequential',
      message: 'Avoid repeated or sequential characters.',
    });
  }
  if (isMostlyPersonal(lower, context)) {
    problems.push({
      rule: 'contains_personal_info',
      message:
        'Do not base the password on your email, name or the service name.',
    });
  }
  return problems;
}
