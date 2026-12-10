import { expireRecoveryRequests } from './recovery-expiry.js';

describe('expireRecoveryRequests', () => {
  it('expires undecided pending requests and approved ones with an unused, expired ticket', async () => {
    const now = new Date('2026-12-09T00:00:00Z');
    const db = {
      recoveryRequest: {
        updateManyAndReturn: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'p1', userId: 'u1' }])
          .mockResolvedValueOnce([{ id: 'a1', userId: 'u2' }]),
      },
    };
    expect(await expireRecoveryRequests(db as never, now)).toEqual([
      { id: 'p1', userId: 'u1', previousStatus: 'pending' },
      { id: 'a1', userId: 'u2', previousStatus: 'approved' },
    ]);
    expect(db.recoveryRequest.updateManyAndReturn).toHaveBeenNthCalledWith(1, {
      where: { status: 'pending', expiresAt: { lte: now } },
      data: { status: 'expired' },
      select: { id: true, userId: true },
    });
    expect(db.recoveryRequest.updateManyAndReturn).toHaveBeenNthCalledWith(2, {
      where: { status: 'approved', ticketExpiresAt: { lte: now } },
      data: { status: 'expired' },
      select: { id: true, userId: true },
    });
  });
});
