import { useClockStore } from '../otp/drift';
import { useNowSecond } from '../otp/ticker';
import { AppText } from './components';
import { requestTimeLabel } from './relativeTime';

/** Live "Just now · 03:30 PM" (shared ticker; server-corrected clock). */
export function useRequestTimeLabel(createdAt: string): string {
  const second = useNowSecond();
  const offsetMs = useClockStore((s) => s.offsetMs) ?? 0;
  return requestTimeLabel(createdAt, second * 1000 + offsetMs);
}

export function RequestTime({ createdAt, testID }: { createdAt: string; testID?: string }) {
  const label = useRequestTimeLabel(createdAt);
  return (
    <AppText variant="small" testID={testID} style={{ fontVariant: ['tabular-nums'] }}>
      {label}
    </AppText>
  );
}
