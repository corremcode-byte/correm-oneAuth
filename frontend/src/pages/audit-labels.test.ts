import { eventLabel, resultTone } from './audit-labels';

describe('audit labels', () => {
  it('names the Phase 7 / final-phase security events', () => {
    expect(eventLabel('device.integrity_blocked')).toBe('Blocked: device failed integrity');
    expect(eventLabel('device.app_assertion_failed')).toBe('App Attest assertion rejected');
    expect(eventLabel('device.attestation_checked')).toBe('Device integrity checked');
    expect(eventLabel('risk.alert')).toBe('Risk alert');
    expect(eventLabel('risk.lock_applied')).toBe('Risk lock applied');
  });

  it('falls back to the raw event type and maps results to tones', () => {
    expect(eventLabel('something.new')).toBe('something.new');
    expect(resultTone('denied')).toBe('error');
    expect(resultTone('success')).toBe('success');
    expect(resultTone('failure')).toBe('warning');
    expect(resultTone('other')).toBe('neutral');
  });
});
