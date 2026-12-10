import { create } from 'zustand';

export type AttestationMode = 'off' | 'monitor' | 'enforce';

/**
 * Phase 7: integrity signals. The verdict comes from the SERVER (it verified
 * Play Integrity / App Attest / key attestation at registration); the mode
 * comes from GET /app/config (admin policy). The app only reacts:
 *  - monitor + failed  -> warning banner, everything still works;
 *  - enforce + failed  -> sensitive features (approvals, backup, recovery
 *    approvals) are blocked on this phone (the server refuses them too).
 */
interface IntegrityState {
  mode: AttestationMode | null;
  /** This device's attestationStatus (passed / failed / unverified / not_checked ...). */
  deviceStatus: string | null;
  setMode(mode: AttestationMode | null): void;
  setDeviceStatus(status: string | null): void;
  reset(): void;
}

export const useIntegrityStore = create<IntegrityState>()((set) => ({
  mode: null,
  deviceStatus: null,
  setMode: (mode) => set({ mode }),
  setDeviceStatus: (deviceStatus) => set({ deviceStatus }),
  reset: () => set({ mode: null, deviceStatus: null }),
}));

export type IntegrityVerdict = 'ok' | 'warn' | 'block';

/** Pure policy: what the app should do with this device's verdict. */
export function integrityVerdict(mode: AttestationMode | null, deviceStatus: string | null): IntegrityVerdict {
  if (deviceStatus !== 'failed') return 'ok';
  if (mode === 'enforce') return 'block';
  if (mode === 'monitor') return 'warn';
  // Mode unknown (offline / old server): warn, never block on missing data.
  return mode === 'off' ? 'ok' : 'warn';
}

export function useIntegrityVerdict(): IntegrityVerdict {
  const mode = useIntegrityStore((s) => s.mode);
  const status = useIntegrityStore((s) => s.deviceStatus);
  return integrityVerdict(mode, status);
}
