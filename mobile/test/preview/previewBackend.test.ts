import { randomBytes } from 'node:crypto';
import { BackupService } from '../../src/backup/BackupService';
import {
  PREVIEW_DEVICE_ID,
  PreviewBackend,
} from '../../src/preview/previewBackend';
import {
  createPreviewServices,
  enterWebPreviewDemo,
} from '../../src/preview/webPreviewDemo';
import { services, setServices } from '../../src/services/app';
import { useAuthStore } from '../../src/stores/authStore';
import { useBackupStore } from '../../src/stores/backupStore';
import { expoAead } from '../../src/vault/aead';
import { fastDerive, PASS } from '../helpers/backupServer';
import { makeServices } from '../helpers/fakeBackend';
import { account, addAccount, secretFor } from '../helpers/vault';

/**
 * The web-preview demo backend (browser only, no real account) must answer
 * like the real backend for the UI paths it serves, and the demo must refuse
 * to start anywhere but the web preview.
 */

const OTHER = '0190f000-0000-7000-8000-00000000a002';
const REQUEST = '0190f000-0000-7000-8000-00000000b001';

function upload(baseVersion: number | null, ciphertext = 'A'.repeat(64)) {
  return {
    baseVersion,
    formatVersion: 1,
    cipher: 'AES-256-GCM',
    kdf: {
      algorithm: 'argon2id',
      salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
      memoryKiB: 19456,
      iterations: 2,
      parallelism: 1,
    },
    wrappedVaultKey: 'B'.repeat(80),
    ciphertext,
  };
}

describe('PreviewBackend (web preview demo server)', () => {
  it('devices: this browser marked current; rename validates; remove hides it; unknown -> 404', () => {
    const b = new PreviewBackend();
    const list = b.handle('GET', '/devices', undefined).body as {
      devices: { id: string; isCurrent: boolean }[];
    };
    expect(list.devices.map((d) => [d.id, d.isCurrent])).toEqual([
      [PREVIEW_DEVICE_ID, true],
      [OTHER, false],
    ]);
    expect(
      b.handle('PATCH', `/devices/${OTHER}`, { displayName: '  ' }).status,
    ).toBe(400);
    expect(
      b.handle('PATCH', `/devices/${OTHER}`, { displayName: 'x'.repeat(65) })
        .status,
    ).toBe(400);
    expect(
      b.handle('PATCH', `/devices/${OTHER}`, { displayName: ' Work ' }).body,
    ).toMatchObject({ displayName: 'Work' });
    expect(b.handle('DELETE', `/devices/${OTHER}`, undefined).status).toBe(204);
    expect(
      (b.handle('GET', '/devices', undefined).body as { devices: unknown[] })
        .devices,
    ).toHaveLength(1);
    expect(b.handle('DELETE', `/devices/${OTHER}`, undefined).status).toBe(404);
  });

  it('recovery codes: low (2) until regenerated', () => {
    const b = new PreviewBackend();
    expect(
      b.handle('GET', '/me/recovery-codes/status', undefined).body,
    ).toEqual({ remaining: 2, total: 10, low: true });
    expect(
      (
        b.handle('POST', '/me/recovery-codes', undefined).body as {
          recoveryCodes: string[];
        }
      ).recoveryCodes,
    ).toHaveLength(10);
    expect(
      b.handle('GET', '/me/recovery-codes/status', undefined).body,
    ).toEqual({ remaining: 10, total: 10, low: false });
  });

  it('recovery request: pending -> cancelled once; a second cancel is 409; unknown id 404', () => {
    const b = new PreviewBackend(() => 1_765_000_000_000);
    expect(
      b.handle('POST', `/me/recovery-requests/${REQUEST}/cancel`, undefined),
    ).toEqual({
      status: 200,
      body: { status: 'cancelled' },
    });
    const { requests } = b.handle('GET', '/me/recovery-requests', undefined)
      .body as { requests: { status: string }[] };
    expect(requests[0]!.status).toBe('cancelled');
    expect(
      b.handle('POST', `/me/recovery-requests/${REQUEST}/cancel`, undefined)
        .status,
    ).toBe(409);
    expect(
      b.handle('POST', '/me/recovery-requests/nope/cancel', undefined).status,
    ).toBe(404);
  });

  it('backups: 409 on stale base, keeps the newest 5, 413 above the limit, 400 on junk, delete all', () => {
    const b = new PreviewBackend();
    expect(b.handle('GET', '/backups/latest', undefined).status).toBe(404);
    for (let v = 0; v < 7; v += 1) {
      expect(
        b.handle('PUT', '/backups', upload(v === 0 ? null : v)).status,
      ).toBe(201);
    }
    const conflict = b.handle('PUT', '/backups', upload(3));
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({
      error: { code: 'BACKUP_VERSION_CONFLICT', details: { latestVersion: 7 } },
    });
    const list = b.handle('GET', '/backups', undefined).body as {
      backups: { version: number }[];
      latestVersion: number;
    };
    expect(list.backups.map((x) => x.version)).toEqual([7, 6, 5, 4, 3]);
    expect(b.handle('GET', '/backups/2', undefined).status).toBe(404);
    expect(b.handle('GET', '/backups/5', undefined).status).toBe(200);
    expect(b.handle('POST', '/backups/5/restored', undefined).status).toBe(204);
    expect(
      b.handle('PUT', '/backups', upload(7, 'A'.repeat(400_000))).status,
    ).toBe(413);
    expect(b.handle('PUT', '/backups', { hello: 'world' }).status).toBe(400);
    expect(b.handle('DELETE', '/backups', undefined).body).toEqual({
      deleted: 5,
    });
    expect(b.handle('GET', '/nope', undefined).status).toBe(404);
  });

  it('fetch(): JSON + 204 like a real Response', async () => {
    const b = new PreviewBackend();
    const ok = await b.fetch('https://preview.invalid/me', { method: 'GET' });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(await ok.text())).toMatchObject({
      currentDeviceId: PREVIEW_DEVICE_ID,
    });
    const empty = await b.fetch('https://preview.invalid/auth/logout', {
      method: 'POST',
      body: '{',
    });
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe('');
  });
});

describe('web preview demo account', () => {
  afterEach(() => setServices(null));

  it('refuses to start on Android / iOS', async () => {
    await expect(enterWebPreviewDemo('android')).rejects.toThrow(
      /only in the web preview/,
    );
    await expect(enterWebPreviewDemo('ios')).rejects.toThrow(
      /only in the web preview/,
    );
  });

  it('web: signs in to the demo account; the REAL backup code round-trips through the demo server', async () => {
    const ctx = makeServices();
    setServices(ctx.services);
    useAuthStore.getState().reset();
    useBackupStore.getState().reset();
    await enterWebPreviewDemo('web');
    expect(useAuthStore.getState()).toMatchObject({
      status: 'signedIn',
      deviceId: PREVIEW_DEVICE_ID,
    });
    expect((await services().api.me()).email).toBe('preview@example.com');

    // Same wiring as createPreviewServices, with the fast test KDF.
    const backend = new PreviewBackend();
    const preview = createPreviewServices(ctx.services, backend);
    await preview.client.acceptTokens({
      tokenType: 'Bearer',
      accessToken: 'preview-access',
      expiresIn: 600,
      refreshToken: 'preview-refresh-token-000000000000000',
      refreshTokenExpiresAt: '2027-01-01T00:00:00.000Z',
    });
    await ctx.vault.unlock();
    await addAccount(
      ctx.vault,
      account({ issuer: 'Demo', secret: secretFor(1) }),
    );
    const backup = new BackupService({
      api: preview.api,
      vault: ctx.vault,
      storage: ctx.storage,
      aead: expoAead,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      derive: fastDerive,
    });
    await expect(backup.enable(PASS)).resolves.toEqual({ uploaded: true });
    await expect(backup.prepareRestore(PASS, null)).resolves.toMatchObject({
      version: 1,
      accountCount: 1,
    });
    await backup.completeRestore('merge');
    expect(ctx.vault.listAccounts()).toHaveLength(1);
    await expect(backup.disable()).resolves.toBe(1);
  });
});
