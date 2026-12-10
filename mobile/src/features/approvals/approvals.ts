import type { AuthApi } from '../../api/endpoints';
import { ErrorCode, isApiError } from '../../api/errors';
import type { ChallengeDecision } from '../../api/signing';
import {
  useApprovalsStore,
  type PendingRequest,
} from '../../stores/approvalsStore';
import { userMessage } from '../errors/messages';

/**
 * Approving phone (Phase 4, doc 4.6): load the open requests and answer one.
 * The server is the judge (number, expiry, replay); this module only turns
 * its answers into UI outcomes.
 */

/** Friendly name of `requestingApplication`. Unknown ids are shown as-is. */
export function applicationLabel(id: string): string {
  switch (id) {
    case 'oneauth-admin':
      return 'OneAuth admin panel';
    case 'oneauth-mobile':
      return 'OneAuth app on a new phone';
    default:
      return id;
  }
}

export function requestTitle(item: Pick<PendingRequest, 'type'>): string {
  if (item.type === 'device_registration')
    return 'Add a new phone to your account?';
  // Phase 6: the web admin asks for a fresh approval before a sensitive action.
  if (item.type === 'generic') return 'Confirm an admin action?';
  return 'Are you trying to sign in?';
}

/** Loads the list into the store (one bearer GET, no prompt). Never throws. */
export async function loadPendingApprovals(
  api: Pick<AuthApi, 'pendingChallenges'>,
  now: () => number = Date.now,
): Promise<void> {
  const store = useApprovalsStore.getState();
  store.startLoading();
  try {
    const result = await api.pendingChallenges();
    useApprovalsStore.getState().setItems(result.challenges, now());
  } catch (error) {
    useApprovalsStore.getState().setError(userMessage(error));
  }
}

export type AnswerOutcome =
  | { kind: 'done'; status: 'approved' | 'denied' | 'not_me' }
  /** Wrong number, the request is still open. */
  | { kind: 'wrong_number'; remainingAttempts: number }
  /** Too many wrong numbers: the request is dead. */
  | { kind: 'blocked' }
  | { kind: 'already_answered' }
  | { kind: 'expired' }
  | { kind: 'gone' };

function mismatchDetails(details: unknown): {
  remaining: number;
  failed: boolean;
} {
  const d = (details ?? {}) as {
    remainingAttempts?: unknown;
    status?: unknown;
  };
  const remaining =
    typeof d.remainingAttempts === 'number' ? d.remainingAttempts : 0;
  return { remaining, failed: d.status === 'failed' || remaining <= 0 };
}

/**
 * Sends the answer (one biometric prompt). Known business outcomes are
 * returned; anything else (offline, timeout, biometric cancelled, 429, 5xx)
 * is thrown for the caller to show and allow a retry.
 */
export async function answerRequest(
  api: Pick<AuthApi, 'respondChallenge'>,
  item: PendingRequest,
  decision: ChallengeDecision,
  number?: string,
): Promise<AnswerOutcome> {
  if (item.simulatedNumber !== undefined)
    return answerSimulated(item, decision, number);
  try {
    const result = await api.respondChallenge(
      item.id,
      decision,
      decision === 'approve' ? number : undefined,
    );
    const status =
      result.status === 'approved' ||
      result.status === 'denied' ||
      result.status === 'not_me'
        ? result.status
        : decision === 'approve'
          ? 'approved'
          : decision === 'deny'
            ? 'denied'
            : 'not_me';
    useApprovalsStore.getState().remove(item.id);
    return { kind: 'done', status };
  } catch (error) {
    const outcome = outcomeOf(error);
    if (!outcome) throw error;
    if (outcome.kind !== 'wrong_number')
      useApprovalsStore.getState().remove(item.id);
    return outcome;
  }
}

function outcomeOf(error: unknown): AnswerOutcome | null {
  if (!isApiError(error) || error.kind !== 'http') return null;
  switch (error.code) {
    case ErrorCode.CHALLENGE_NUMBER_MISMATCH: {
      const { remaining, failed } = mismatchDetails(error.details);
      return failed
        ? { kind: 'blocked' }
        : { kind: 'wrong_number', remainingAttempts: remaining };
    }
    case ErrorCode.CHALLENGE_ALREADY_ANSWERED: {
      const status = (error.details as { status?: unknown } | undefined)
        ?.status;
      if (status === 'failed') return { kind: 'blocked' };
      if (status === 'expired') return { kind: 'expired' };
      return { kind: 'already_answered' };
    }
    case ErrorCode.CHALLENGE_EXPIRED:
      return { kind: 'expired' };
    case ErrorCode.CHALLENGE_NOT_FOUND:
    case ErrorCode.NOT_FOUND:
      return { kind: 'gone' };
    default:
      return null;
  }
}

// ------------------------------------------------- web preview simulation ----

const simulatedAttempts = new Map<string, number>();

function randomTwoDigits(): string {
  return String(10 + Math.floor(Math.random() * 90));
}

/** A fake request for the web preview (no server, nothing is signed). */
export function simulatedRequest(now: number = Date.now()): PendingRequest {
  const id = `sim-${now.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  return {
    id,
    type: 'login_admin',
    requestingApplication: 'oneauth-admin',
    status: 'pending',
    context: {
      ip: '192.168.1.20',
      location: 'Local network',
      browser: 'Chrome on Windows',
    },
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 120_000).toISOString(),
    expiresIn: 120,
    remainingAttempts: 3,
    deadline: now + 120_000,
    simulatedNumber: randomTwoDigits(),
  };
}

function answerSimulated(
  item: PendingRequest,
  decision: ChallengeDecision,
  number?: string,
): AnswerOutcome {
  const store = useApprovalsStore.getState();
  if (Date.now() >= item.deadline) {
    store.remove(item.id);
    return { kind: 'expired' };
  }
  if (decision !== 'approve') {
    store.remove(item.id);
    return { kind: 'done', status: decision === 'deny' ? 'denied' : 'not_me' };
  }
  if (number === item.simulatedNumber) {
    store.remove(item.id);
    simulatedAttempts.delete(item.id);
    return { kind: 'done', status: 'approved' };
  }
  const used = (simulatedAttempts.get(item.id) ?? 0) + 1;
  simulatedAttempts.set(item.id, used);
  const remaining = Math.max(0, item.remainingAttempts - used);
  if (remaining === 0) {
    store.remove(item.id);
    simulatedAttempts.delete(item.id);
    return { kind: 'blocked' };
  }
  return { kind: 'wrong_number', remainingAttempts: remaining };
}

/** "1:05" for a countdown. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
