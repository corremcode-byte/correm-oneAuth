import type { Tone } from '../components/ui/Display';

export function userStatusTone(status: string): Tone {
  switch (status) {
    case 'active':
      return 'success';
    case 'invited':
      return 'primary';
    case 'locked':
      return 'warning';
    case 'disabled':
    case 'deleted':
      return 'error';
    default:
      return 'neutral';
  }
}

export function userStatusLabel(status: string, lockedUntil?: string | null): string {
  if (status === 'active' && lockedUntil && Date.parse(lockedUntil) > Date.now()) return 'Locked';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function roleLabel(role: string): string {
  return role === 'superadmin' ? 'Superadmin' : 'User';
}
