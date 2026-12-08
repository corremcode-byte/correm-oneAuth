import { detailIssues } from '../../api/errors';

/**
 * Client-side password HINTS (doc 3.5 / 9.2, NIST SP 800-63B-4): length
 * 12..128, no composition rules, no personal info, no obvious patterns.
 * The backend is the authority (bundled blocklist of ~96k passwords); its
 * PASSWORD_POLICY_VIOLATION details are shown next to these hints.
 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export type HintId = 'length' | 'max_length' | 'personal' | 'pattern';

export interface PasswordHint {
  id: HintId;
  ok: boolean;
  label: string;
}

const SERVICE_WORDS = ['correm', 'oneauth', 'password'];

function hasRepeatOrSequence(value: string): boolean {
  if (/(.)\1{3,}/.test(value)) return true;
  const lower = value.toLowerCase();
  let run = 1;
  for (let i = 1; i < lower.length; i += 1) {
    const diff = lower.charCodeAt(i) - lower.charCodeAt(i - 1);
    run = diff === 1 || diff === -1 ? run + 1 : 1;
    if (run >= 5) return true;
  }
  return false;
}

export function passwordHints(
  password: string,
  context: { email?: string | null; name?: string | null } = {},
): PasswordHint[] {
  const length = [...password].length;
  const lower = password.toLowerCase();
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

  return [
    {
      id: 'length',
      ok: length >= PASSWORD_MIN,
      label: `At least ${PASSWORD_MIN} characters (a few random words work well)`,
    },
    {
      id: 'max_length',
      ok: length <= PASSWORD_MAX,
      label: `At most ${PASSWORD_MAX} characters`,
    },
    {
      id: 'personal',
      ok: !personal.some((w) => lower.includes(w)),
      label: 'Does not contain your name, email or the app name',
    },
    {
      id: 'pattern',
      ok: password.length === 0 || !hasRepeatOrSequence(password),
      label: 'No long repeats or sequences (aaaa, 12345, abcde)',
    },
  ];
}

export function hintsPass(hints: PasswordHint[]): boolean {
  return hints.every((h) => h.ok);
}

/** Messages of a PASSWORD_POLICY_VIOLATION error (rule-level, from the server). */
export function policyViolationMessages(error: unknown): string[] {
  return detailIssues(error).map((i) => i.message);
}
