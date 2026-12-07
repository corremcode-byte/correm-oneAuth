import { z } from 'zod';

/** Emails are stored and compared lower-case and trimmed (doc 8.5 lower(email)). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return at === -1 ? '' : email.slice(at + 1).toLowerCase();
}

/** Shared zod field: valid email, max 254 chars (RFC 5321), normalised. */
export const emailField = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email('must be a valid email address'))
  .transform(normalizeEmail);
