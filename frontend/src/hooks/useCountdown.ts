import { useEffect, useState } from 'react';

/**
 * Seconds left until `deadline` (ms epoch), updated every second; null = stopped.
 * `maxSeconds` caps the value (the server's expiresIn) until the first tick.
 */
export function useCountdown(
  deadline: number | null,
  maxSeconds = Number.POSITIVE_INFINITY,
): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return deadline === null
    ? 0
    : Math.min(maxSeconds, Math.max(0, Math.ceil((deadline - now) / 1000)));
}
