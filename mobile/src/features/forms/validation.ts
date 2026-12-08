/**
 * Client-side form validation (fast feedback only; the backend validates
 * again). Messages are user-facing.
 */

// Same spirit as the backend email field: one @, a dot in the domain, no spaces.
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

export function validateEmail(value: string): string | null {
  const v = value.trim();
  if (v.length === 0) return 'Enter your email.';
  if (v.length > 254 || !EMAIL.test(v)) return 'Enter a valid email address.';
  return null;
}

export function validatePasswordPresent(value: string): string | null {
  if (value.length === 0) return 'Enter your password.';
  if (value.length > 1024) return 'This password is too long.';
  return null;
}

export function normaliseOtp(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

export function validateOtp(value: string): string | null {
  if (value.length === 0) return 'Enter the 6-digit code.';
  if (!/^\d{6}$/.test(value)) return 'The code has 6 digits.';
  return null;
}

/** Recovery codes look like XXXXX-XXXXX; separators/spaces are optional. */
export function normaliseRecoveryCode(value: string): string {
  return value.trim().toUpperCase();
}

export function validateRecoveryCode(value: string): string | null {
  const compact = value.replace(/[\s-]/g, '');
  if (compact.length === 0) return 'Enter one of your recovery codes.';
  if (!/^[A-Za-z0-9]{8,16}$/.test(compact)) {
    return 'That does not look like a recovery code.';
  }
  return null;
}

export function validateNewPassword(
  value: string,
  confirm: string,
): string | null {
  if (value.length === 0) return 'Choose a password.';
  if (value !== confirm) return 'The passwords do not match.';
  return null;
}
