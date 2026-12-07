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
