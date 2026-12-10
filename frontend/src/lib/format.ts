/** Display helpers (Stitch: "Dec 6, 2026 · 14:32 UTC", tabular numbers). */

const DATE = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const TIME = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
});
const TIME_SECONDS = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  timeZone: 'UTC',
});

export function formatDateTime(value: string | null | undefined, withSeconds = false): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${DATE.format(date)} · ${(withSeconds ? TIME_SECONDS : TIME).format(date)} UTC`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : DATE.format(date);
}

export function formatRelative(value: string, now = Date.now()): string {
  const diff = Math.round((now - new Date(value).getTime()) / 1000);
  if (Number.isNaN(diff)) return '—';
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86_400)}d ago`;
}

/** mm:ss for countdowns. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** "03h 42m left" style for the recovery delay. */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function initials(name: string | null | undefined, email: string): string {
  const source = name?.trim() || email.split('@')[0] || '?';
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  const letters =
    parts.length >= 2 ? `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}` : source.slice(0, 2);
  return letters.toUpperCase();
}

export function hardwareLabel(level: string): string {
  switch (level) {
    case 'secure_enclave':
      return 'Secure Enclave';
    case 'strongbox':
      return 'StrongBox';
    case 'tee':
      return 'TEE';
    case 'software':
      return 'Software';
    default:
      return level;
  }
}

export function platformLabel(platform: string, osVersion?: string | null): string {
  const name = platform === 'ios' ? 'iOS' : platform === 'android' ? 'Android' : platform;
  return osVersion ? `${name} ${osVersion}` : name;
}

export function attestationLabel(status: string): string {
  switch (status) {
    case 'passed':
      return 'Verified';
    case 'failed':
      return 'Failed';
    case 'not_checked':
      return 'Not checked';
    case 'unsupported':
      return 'Unsupported';
    default:
      return status.replace(/_/g, ' ');
  }
}
