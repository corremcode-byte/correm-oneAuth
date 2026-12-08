import { useEffect, useState } from 'react';

/**
 * Whole seconds left until `target` (ms epoch); 0 when passed. Re-renders
 * every second while counting. The value is derived during render (no state
 * copy of it), so a new `target` is reflected immediately.
 */
export function useCountdown(target: number | null, now: () => number = Date.now): number {
  const [, setTick] = useState(0);
  const left = target === null ? 0 : Math.max(0, Math.ceil((target - now()) / 1000));

  useEffect(() => {
    if (target === null) return undefined;
    const id = setInterval(() => {
      setTick((n) => n + 1);
      if (target - now() <= 0) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [target, now]);

  return left;
}
