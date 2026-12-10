import {
  appAttestClientDataHash,
  keyAttestationChallenge,
  PLAY_INTEGRITY_PREFIX,
  playIntegrityRequestHash,
} from './integrity-messages.js';

/**
 * SHARED TEST VECTORS: the mobile app (src/security/integrityMessages.ts) must
 * produce exactly these values. Change both sides together.
 */
export const INTEGRITY_VECTORS = [
  {
    nonce: 'n0nce-ABC_123',
    keyAttestationChallengeBase64: 'bjBuY2UtQUJDXzEyMw==',
    playIntegrityRequestHash:
      '86f3773a7a917ffcb58ab39d92246967a01fae23baf104489ecced731796d09b',
    appAttestClientDataHashBase64:
      '0gpnuOuNHS2xwp15xhDLOI3IiizUtjev6r/DFhnEa/4=',
  },
  {
    nonce: 'Zm9vYmFy-registration-nonce',
    keyAttestationChallengeBase64: 'Wm05dlltRnktcmVnaXN0cmF0aW9uLW5vbmNl',
    playIntegrityRequestHash:
      'b9628b31a59d136338c2a113c3775d24079ef17d5a135c14e390af0f4ab47b23',
    appAttestClientDataHashBase64:
      'PlbmYltpI94CeWbP6RWWZHumiF4IunVpDgCr/LjPXwc=',
  },
] as const;

describe('integrity messages (shared with the mobile app)', () => {
  it('uses the versioned Play Integrity prefix', () => {
    expect(PLAY_INTEGRITY_PREFIX).toBe('ONEAUTH-INTEGRITY-V1\n');
  });

  it.each(INTEGRITY_VECTORS)('matches the vectors for $nonce', (vector) => {
    expect(keyAttestationChallenge(vector.nonce).toString('base64')).toBe(
      vector.keyAttestationChallengeBase64,
    );
    expect(playIntegrityRequestHash(vector.nonce)).toBe(
      vector.playIntegrityRequestHash,
    );
    expect(appAttestClientDataHash(vector.nonce).toString('base64')).toBe(
      vector.appAttestClientDataHashBase64,
    );
  });
});
