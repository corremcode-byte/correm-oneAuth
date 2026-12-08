import { render, screen } from '@testing-library/react-native';
import { webPreviewProblem, isWebPreview } from '../../src/config/webPreview';
import { secureStoreBackend as webSecureStore } from '../../src/security/secureStoreBackend.web';
import { bootstrap, setServices } from '../../src/services/app';
import { useAuthStore } from '../../src/stores/authStore';
import { useVaultStore } from '../../src/stores/vaultStore';
import { WebPreviewBanner } from '../../src/ui/WebPreviewBanner';
import { createFileStore as createWebFileStore } from '../../src/vault/fileStore.web';
import { iconFor, initialOf, isIconKey, suggestIconKey } from '../../src/vault/icons';
import { dragTargetIndex, filterAccounts, foldText, moveItem } from '../../src/vault/search';
import type { AccountSummary } from '../../src/vault/types';
import { closeVault, openVault, syncVaultStore } from '../../src/vault/useVaultLifecycle';
import { VaultService } from '../../src/vault/VaultService';
import { expoAead } from '../../src/vault/aead';
import { makeServices, memoryFileStore } from '../helpers/fakeBackend';
import { account, addAccount } from '../helpers/vault';

function summary(issuer: string, accountName: string, id = issuer + accountName): AccountSummary {
  return { id, type: 'totp', issuer, accountName, algorithm: 'SHA1', digits: 6, period: 30, counter: 0, iconKey: 'generic', sortOrder: 0, createdAt: 0 };
}

describe('search / reorder helpers', () => {
  const list = [summary('GitHub', 'alice@work.com'), summary('Café Lumière', 'bob'), summary('', 'राहुल')];

  it('filters by every word, case- and accent-insensitive', () => {
    expect(filterAccounts(list, '')).toHaveLength(3);
    expect(filterAccounts(list, 'github')).toEqual([list[0]]);
    expect(filterAccounts(list, 'cafe LUMIERE')).toEqual([list[1]]);
    expect(filterAccounts(list, 'alice work')).toEqual([list[0]]);
    expect(filterAccounts(list, 'राहुल')).toEqual([list[2]]);
    expect(filterAccounts(list, 'zzz')).toEqual([]);
    expect(foldText(' ÀÉÎ ')).toBe('aei');
  });

  it('moveItem / dragTargetIndex', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, -5)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 9, 0)).toEqual(['a', 'b']);
    expect(dragTargetIndex(1, 150, 72, 5)).toBe(3);
    expect(dragTargetIndex(1, -1000, 72, 5)).toBe(0);
    expect(dragTargetIndex(1, 1000, 72, 5)).toBe(4);
    expect(dragTargetIndex(2, 20, 72, 5)).toBe(2);
    expect(dragTargetIndex(2, 50, 0, 5)).toBe(2);
    expect(dragTargetIndex(0, 50, 72, 0)).toBe(0);
  });

  it('icons: suggestion by issuer, unknown keys fall back, initials', () => {
    expect(suggestIconKey('GitHub')).toBe('dark');
    expect(suggestIconKey('Amazon Web Services')).toBe('orange');
    expect(suggestIconKey('Unknown Co')).toBe('generic');
    expect(suggestIconKey('')).toBe('generic');
    expect(iconFor('nope').key).toBe('generic');
    expect(isIconKey('blue')).toBe(true);
    expect(isIconKey('nope')).toBe(false);
    expect(initialOf('', 'राहुल')).toBe('र');
    expect(initialOf('github', 'x')).toBe('G');
    expect(initialOf(' ', ' ')).toBe('?');
  });
});

describe('vault lifecycle -> UI store', () => {
  let ctx: ReturnType<typeof makeServices>;
  beforeEach(() => {
    ctx = makeServices();
    setServices(ctx.services);
    useVaultStore.getState().reset();
  });
  afterEach(() => setServices(null));

  it('open -> ready with summaries; close -> locked and empty', async () => {
    await ctx.vault.unlock();
    await addAccount(ctx.vault, account());
    ctx.vault.lock();
    await openVault(ctx.vault);
    expect(useVaultStore.getState()).toMatchObject({ status: 'ready', error: null });
    expect(useVaultStore.getState().accounts).toHaveLength(1);
    expect(JSON.stringify(useVaultStore.getState())).not.toContain('secret');
    useVaultStore.getState().set({ pendingUndo: { id: 'x', label: 'y' } });
    closeVault(ctx.vault);
    expect(useVaultStore.getState()).toMatchObject({ status: 'locked', accounts: [], pendingUndo: null });
    expect(ctx.vault.isUnlocked()).toBe(false);
  });

  it('a damaged vault puts a typed error in the store (no throw)', async () => {
    const files = memoryFileStore();
    await files.write('not json');
    await ctx.storage.setVaultKey('A'.repeat(43) + '=');
    const vault = new VaultService({ keys: ctx.storage, files, aead: expoAead, randomBytes: (n) => new Uint8Array(n) });
    await openVault(vault);
    expect(useVaultStore.getState()).toMatchObject({ status: 'error', error: { kind: 'corrupt' } });
    syncVaultStore(vault);
    expect(useVaultStore.getState().status).toBe('error');
  });

  it('unexpected failures are reported as storage errors', async () => {
    const vault = { isUnlocked: () => false, unlock: async () => Promise.reject(new Error('boom')) } as unknown as VaultService;
    await openVault(vault);
    expect(useVaultStore.getState()).toMatchObject({ status: 'error', error: { kind: 'storage' } });
  });

  it('reinstall (new install id): bootstrap wipes the vault key AND ciphertext', async () => {
    const files = memoryFileStore();
    const vault = new VaultService({ keys: ctx.storage, files, aead: expoAead, randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i) });
    ctx.services.vault = vault;
    await ctx.storage.wipeIfNewInstall('ios:1');
    await vault.unlock();
    await addAccount(vault, account());
    vault.lock();
    expect(files.contents()).not.toBeNull();

    await bootstrap(ctx.services, async () => 'ios:1'); // same install: kept
    expect(files.contents()).not.toBeNull();
    expect(await ctx.storage.getVaultKey()).not.toBeNull();

    await bootstrap(ctx.services, async () => 'ios:2'); // reinstall: wiped
    expect(files.contents()).toBeNull();
    expect(await ctx.storage.getVaultKey()).toBeNull();
    await vault.unlock();
    expect(vault.listAccounts()).toEqual([]);
    useAuthStore.getState().reset();
  });
});

describe('web preview', () => {
  const store = new Map<string, string>();
  beforeAll(() => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });
  afterAll(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it('production builds refuse to run on web; dev/preview show a banner', async () => {
    expect(webPreviewProblem({ appEnv: 'production' }, 'web')).toMatch(/not secure/);
    expect(webPreviewProblem({ appEnv: 'development' }, 'web')).toBeNull();
    expect(webPreviewProblem({ appEnv: 'production' }, 'android')).toBeNull();
    expect(isWebPreview('web')).toBe(true);
    expect(isWebPreview('ios')).toBe(false);
    await render(<WebPreviewBanner os="web" />);
    expect(screen.getByTestId('web-preview-banner')).toHaveTextContent('WEB PREVIEW - not secure', { exact: false });
  });

  it('no banner on phones', async () => {
    await render(<WebPreviewBanner os="android" />);
    expect(screen.queryByTestId('web-preview-banner')).toBeNull();
  });

  it('localStorage fallbacks for SecureStore and the vault file (prefixed keys)', async () => {
    await webSecureStore.setItemAsync('k', 'v');
    expect(await webSecureStore.getItemAsync('k')).toBe('v');
    expect([...store.keys()]).toEqual(['oneauth.web-preview.secure.k']);
    await webSecureStore.deleteItemAsync('k');
    expect(await webSecureStore.getItemAsync('k')).toBeNull();

    const files = createWebFileStore('t.json');
    expect(await files.read()).toBeNull();
    await files.write('cipher');
    expect(await files.read()).toBe('cipher');
    await files.delete();
    expect(await files.read()).toBeNull();
  });
});
