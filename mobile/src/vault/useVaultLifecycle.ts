import { useEffect } from 'react';
import { logger } from '../security/logger';
import { services } from '../services/app';
import { useVaultStore } from '../stores/vaultStore';
import { isVaultError, type VaultService } from './VaultService';

/** Copies the vault's (secret-free) summaries into the UI store. */
export function syncVaultStore(vault: VaultService): void {
  const store = useVaultStore.getState();
  if (vault.isUnlocked()) {
    store.set({ status: 'ready', error: null, accounts: vault.listAccounts() });
  } else if (store.status !== 'error') {
    store.set({ status: store.status === 'opening' ? 'opening' : 'locked', accounts: [] });
  }
}

export async function openVault(vault: VaultService): Promise<void> {
  if (vault.isUnlocked()) {
    syncVaultStore(vault);
    return;
  }
  useVaultStore.getState().set({ status: 'opening', error: null });
  try {
    await vault.unlock();
    syncVaultStore(vault);
  } catch (error) {
    if (isVaultError(error)) {
      logger.warn('Vault could not be opened', { kind: error.kind });
      useVaultStore.getState().set({
        status: 'error',
        error: { kind: error.kind, message: error.message },
        accounts: [],
      });
    } else {
      logger.error('Vault open failed', error);
      useVaultStore.getState().set({
        status: 'error',
        error: { kind: 'storage', message: 'Your accounts could not be opened. Try again.' },
        accounts: [],
      });
    }
  }
}

export function closeVault(vault: VaultService): void {
  vault.lock();
  useVaultStore.getState().reset();
}

/**
 * Opens the vault while the app is unlocked (or the app lock is off) and
 * forgets every decrypted value as soon as the app locks (doc 4.5: codes
 * only after unlock).
 */
export function useVaultLifecycle(canOpen: boolean): void {
  useEffect(() => {
    if (!canOpen) return undefined;
    const vault = services().vault;
    const unsubscribe = vault.subscribe(() => syncVaultStore(vault));
    void openVault(vault);
    return () => {
      unsubscribe();
      closeVault(vault);
    };
  }, [canOpen]);
}
