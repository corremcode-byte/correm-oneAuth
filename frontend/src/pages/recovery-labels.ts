import type { Tone } from '../components/ui/Display';

export function recoveryStatusTone(status: string): Tone {
  switch (status) {
    case 'pending':
      return 'warning';
    case 'approved':
    case 'completed':
      return 'success';
    case 'rejected':
      return 'error';
    default:
      return 'neutral';
  }
}
