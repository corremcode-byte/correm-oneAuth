/**
 * "Just now" / "3 min ago" for request times (Stitch approvals). `nowMs`
 * should already be corrected to server time (phone clock + measured
 * offset), so a wrong phone clock does not say "in the future".
 * Older than an hour → null (the caller shows the clock time instead).
 */
export function relativeTime(thenMs: number, nowMs: number): string | null {
  if (!Number.isFinite(thenMs) || !Number.isFinite(nowMs)) return null;
  const seconds = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return null;
}

/** "Just now · 03:30 PM", or just the clock time for older requests. */
export function requestTimeLabel(createdAt: string, nowMs: number): string {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return 'Unknown';
  const clock = created.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const relative = relativeTime(created.getTime(), nowMs);
  return relative ? `${relative} · ${clock}` : clock;
}
