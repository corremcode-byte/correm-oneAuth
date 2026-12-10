/** The admin closed the "Confirm on your phone" dialog. */
export class ReauthCancelled extends Error {
  constructor() {
    super('Re-approval cancelled.');
    this.name = 'ReauthCancelled';
  }
}

/** Poll interval for the re-approval (the phone usually answers within seconds). */
export const REAUTH_POLL_MS = 2000;
