/** BullMQ queue names (shared by the API producers and the worker). */
export const EMAIL_QUEUE = 'email';
export const MAINTENANCE_QUEUE = 'maintenance';

/** Email jobs: retried with exponential backoff (10 s, 20 s, 40 s, ...). */
export const EMAIL_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 10_000 },
  // Payloads are encrypted, but still do not keep them longer than useful.
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3_600 },
} as const;

/** Push jobs (B7): one job per (challenge, device). Data = ids only. */
export const PUSH_QUEUE = 'push';

/**
 * Challenges live 2 minutes, so retries are short: base 2 s exponential
 * (2, 4, 8 s ...). A job for a challenge that is no longer pending is skipped.
 */
export function pushJobOptions(attempts: number, baseDelayMs: number) {
  return {
    attempts,
    backoff: { type: 'exponential', delay: baseDelayMs },
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 24 * 3_600 },
  } as const;
}
