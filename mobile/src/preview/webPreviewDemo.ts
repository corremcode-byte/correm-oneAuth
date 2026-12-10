import * as Crypto from 'expo-crypto';
import { ApiClient } from '../api/client';
import { createAuthApi } from '../api/endpoints';
import { BackupService } from '../backup/BackupService';
import { isWebPreview } from '../config/webPreview';
import { services, setServices, type AppServices } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import { expoAead } from '../vault/aead';
import { PREVIEW_DEVICE_ID, PreviewBackend } from './previewBackend';

/**
 * WEB PREVIEW ONLY: "demo account" so the signed-in screens can be seen in a
 * browser (no hardware key exists there, so a real sign-in is impossible).
 * The ApiClient talks to an in-memory PreviewBackend, requests are "signed"
 * with a fixed placeholder, tokens live in memory only. The vault and the
 * backup crypto are the REAL code (Web Crypto AES-GCM + Argon2id in JS).
 * Refuses to run anywhere but the web preview.
 */
export function createPreviewServices(
  base: AppServices,
  backend = new PreviewBackend(),
): AppServices {
  let refreshToken: string | null = null;
  const client = new ApiClient({
    baseUrl: 'https://preview.invalid',
    timeoutMs: 10_000,
    appVersion: '0.1.0',
    platform: 'web',
    tokenStore: {
      getRefreshToken: async () => refreshToken,
      setRefreshToken: async (token) => {
        refreshToken = token;
      },
    },
    device: { getDeviceId: async () => PREVIEW_DEVICE_ID },
    signer: { sign: async () => 'cHJldmlldw==' },
    randomBytes: (n) => Crypto.getRandomBytes(n),
    fetch: backend.fetch,
  });
  const api = createAuthApi(client);
  return {
    ...base,
    client,
    api,
    push: undefined,
    backup: new BackupService({
      api,
      vault: base.vault,
      storage: base.storage,
      aead: expoAead,
      randomBytes: (n) => Crypto.getRandomBytes(n),
    }),
  };
}

export async function enterWebPreviewDemo(os?: string): Promise<void> {
  if (!isWebPreview(os))
    throw new Error('The demo account exists only in the web preview.');
  const preview = createPreviewServices(services());
  setServices(preview);
  await preview.client.acceptTokens({
    tokenType: 'Bearer',
    accessToken: 'preview-access-token-not-a-real-jwt',
    expiresIn: 86_400,
    refreshToken: 'preview-refresh-token-not-real-000000',
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  useAuthStore.getState().completeSignIn({ deviceId: PREVIEW_DEVICE_ID });
}
