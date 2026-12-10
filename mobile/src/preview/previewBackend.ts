/**
 * WEB PREVIEW ONLY: an in-browser stand-in for the backend so the
 * signed-in Phase 5 screens (devices, recovery codes, recovery requests,
 * encrypted backup) can be seen and clicked in the browser preview, where
 * no hardware device key exists (doc: the web build is a UI harness, never
 * secure, refused in production). It mirrors the backend's answers and
 * rules that matter for the UI (409 stale backup version, keep the last 5
 * versions, size limit, 404s) but checks NO signature and holds no real
 * account. Never used on Android / iOS.
 */
export const PREVIEW_DEVICE_ID = '0190f000-0000-7000-8000-00000000a001';
const OTHER_DEVICE_ID = '0190f000-0000-7000-8000-00000000a002';
const REQUEST_ID = '0190f000-0000-7000-8000-00000000b001';
const KEEP_VERSIONS = 5;
const MAX_BYTES = 262_144;

interface StoredBackup {
  version: number;
  formatVersion: number;
  cipher: string;
  kdf: unknown;
  wrappedVaultKey: string;
  ciphertext: string;
  sizeBytes: number;
  createdAt: string;
  createdByDeviceId: string;
}

interface Reply {
  status: number;
  body?: unknown;
}

function error(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Reply {
  return {
    status,
    body: {
      statusCode: status,
      error: { code, message, ...(details === undefined ? {} : { details }) },
      requestId: 'preview',
    },
  };
}

function base64Length(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

export class PreviewBackend {
  private readonly backups: StoredBackup[] = [];
  private readonly devices = [
    this.device(
      PREVIEW_DEVICE_ID,
      'This browser (preview)',
      'web',
      'software',
      'not_checked',
    ),
    this.device(OTHER_DEVICE_ID, 'Old Pixel', 'android', 'strongbox', 'passed'),
  ];
  private remainingCodes = 2;
  private request = {
    id: REQUEST_ID,
    status: 'pending',
    requestedAt: new Date(Date.now() - 3_600_000).toISOString(),
    delayUntil: new Date(Date.now() + 20 * 3_600_000).toISOString(),
    expiresAt: new Date(Date.now() + 160 * 3_600_000).toISOString(),
    decidedAt: null as string | null,
    ticketExpiresAt: null as string | null,
  };

  constructor(private readonly now: () => number = Date.now) {}

  private device(
    id: string,
    displayName: string,
    platform: string,
    keyHardwareLevel: string,
    attestationStatus: string,
  ) {
    const at = new Date(Date.now() - 86_400_000).toISOString();
    return {
      id,
      platform,
      model: platform === 'web' ? 'Browser' : 'Pixel 8',
      osVersion: platform === 'web' ? null : '15',
      appVersion: '0.1.0',
      displayName: displayName as string | null,
      keyHardwareLevel,
      attestationStatus,
      status: 'active',
      lastSeenAt: at,
      createdAt: at,
      revokedAt: null as string | null,
      revokeReason: null as string | null,
    };
  }

  private latest(): number | null {
    return this.backups.length > 0
      ? this.backups[this.backups.length - 1]!.version
      : null;
  }

  handle(method: string, path: string, body: unknown): Reply {
    const route = `${method} ${path}`;
    const deviceMatch = /^\/devices\/([^/]+)$/.exec(path);
    const versionMatch = /^\/backups\/(\d+)$/.exec(path);
    const restoredMatch = /^\/backups\/(\d+)\/restored$/.exec(path);
    const cancelMatch = /^\/me\/recovery-requests\/([^/]+)\/cancel$/.exec(path);

    switch (route) {
      case 'GET /me':
        return {
          status: 200,
          body: {
            id: '0190f000-0000-7000-8000-00000000c001',
            email: 'preview@example.com',
            name: 'Preview User',
            role: 'user',
            status: 'active',
            emailVerifiedAt: new Date(0).toISOString(),
            passwordChangedAt: null,
            createdAt: new Date(0).toISOString(),
            currentDeviceId: PREVIEW_DEVICE_ID,
            unusedRecoveryCodes: this.remainingCodes,
          },
        };
      case 'GET /devices':
        return {
          status: 200,
          body: {
            devices: this.devices
              .filter((d) => d.status === 'active')
              .map((d) => ({ ...d, isCurrent: d.id === PREVIEW_DEVICE_ID })),
          },
        };
      case 'GET /me/recovery-codes/status':
        return {
          status: 200,
          body: {
            remaining: this.remainingCodes,
            total: 10,
            low: this.remainingCodes <= 2,
          },
        };
      case 'POST /me/recovery-codes':
        this.remainingCodes = 10;
        return {
          status: 201,
          body: {
            recoveryCodes: Array.from(
              { length: 10 },
              (_, i) => `PREV${i}-DEMO${i}`,
            ),
          },
        };
      case 'GET /me/recovery-requests':
        return { status: 200, body: { requests: [this.request] } };
      case 'GET /challenges/pending':
        return { status: 200, body: { challenges: [] } };
      case 'POST /auth/logout':
      case 'PATCH /devices/me/push-token':
        return { status: 204 };
      case 'GET /backups':
        return {
          status: 200,
          body: {
            backups: [...this.backups].reverse().map((b) => ({
              version: b.version,
              formatVersion: b.formatVersion,
              cipher: b.cipher,
              kdfAlgorithm:
                (b.kdf as { algorithm?: string }).algorithm ?? 'unknown',
              sizeBytes: b.sizeBytes,
              createdAt: b.createdAt,
              createdByDevice: {
                id: b.createdByDeviceId,
                displayName: 'This browser (preview)',
              },
            })),
            latestVersion: this.latest(),
            keepVersions: KEEP_VERSIONS,
            maxBytes: MAX_BYTES,
          },
        };
      case 'PUT /backups':
        return this.upload(body);
      case 'DELETE /backups': {
        const deleted = this.backups.length;
        this.backups.length = 0;
        return { status: 200, body: { deleted } };
      }
      case 'GET /backups/latest': {
        const latest = this.backups[this.backups.length - 1];
        return latest
          ? { status: 200, body: latest }
          : error(404, 'NOT_FOUND', 'Backup not found.');
      }
      default:
        break;
    }

    if (versionMatch && method === 'GET') {
      const found = this.backups.find(
        (b) => b.version === Number(versionMatch[1]),
      );
      return found
        ? { status: 200, body: found }
        : error(404, 'NOT_FOUND', 'Backup not found.');
    }
    if (restoredMatch && method === 'POST') {
      return this.backups.some((b) => b.version === Number(restoredMatch[1]))
        ? { status: 204 }
        : error(404, 'NOT_FOUND', 'Backup not found.');
    }
    if (deviceMatch && (method === 'PATCH' || method === 'DELETE')) {
      const device = this.devices.find(
        (d) =>
          d.id === decodeURIComponent(deviceMatch[1]!) && d.status === 'active',
      );
      if (!device) return error(404, 'NOT_FOUND', 'Device not found.');
      if (method === 'DELETE') {
        device.status = 'revoked';
        return { status: 204 };
      }
      const name = (body as { displayName?: unknown } | undefined)?.displayName;
      if (
        typeof name !== 'string' ||
        name.trim().length === 0 ||
        name.length > 64
      ) {
        return error(400, 'VALIDATION_FAILED', 'The request is invalid.');
      }
      device.displayName = name.trim();
      return {
        status: 200,
        body: { ...device, isCurrent: device.id === PREVIEW_DEVICE_ID },
      };
    }
    if (cancelMatch && method === 'POST') {
      if (decodeURIComponent(cancelMatch[1]!) !== this.request.id)
        return error(404, 'NOT_FOUND', 'Not found.');
      if (
        this.request.status !== 'pending' &&
        this.request.status !== 'approved'
      ) {
        return error(
          409,
          'INVALID_STATE_TRANSITION',
          'This request is no longer open.',
        );
      }
      this.request = {
        ...this.request,
        status: 'cancelled',
        decidedAt: new Date(this.now()).toISOString(),
      };
      return { status: 200, body: { status: 'cancelled' } };
    }
    return error(404, 'NOT_FOUND', 'Not available in the web preview.');
  }

  private upload(body: unknown): Reply {
    const b = body as Partial<StoredBackup> & { baseVersion?: number | null };
    if (
      !b ||
      typeof b.ciphertext !== 'string' ||
      typeof b.wrappedVaultKey !== 'string' ||
      b.formatVersion !== 1 ||
      b.cipher !== 'AES-256-GCM'
    ) {
      return error(400, 'VALIDATION_FAILED', 'The request is invalid.');
    }
    const size = base64Length(b.ciphertext);
    if (size > MAX_BYTES) {
      return error(413, 'BACKUP_TOO_LARGE', 'The backup is too large.', {
        maxBytes: MAX_BYTES,
        sizeBytes: size,
      });
    }
    const latest = this.latest();
    if ((b.baseVersion ?? null) !== latest) {
      return error(
        409,
        'BACKUP_VERSION_CONFLICT',
        'A newer backup exists (uploaded from another device). Download it first.',
        {
          latestVersion: latest,
        },
      );
    }
    const version = (latest ?? 0) + 1;
    const createdAt = new Date(this.now()).toISOString();
    this.backups.push({
      version,
      formatVersion: 1,
      cipher: 'AES-256-GCM',
      kdf: b.kdf,
      wrappedVaultKey: b.wrappedVaultKey,
      ciphertext: b.ciphertext,
      sizeBytes: size,
      createdAt,
      createdByDeviceId: PREVIEW_DEVICE_ID,
    });
    let pruned = 0;
    while (this.backups.length > KEEP_VERSIONS) {
      this.backups.shift();
      pruned += 1;
    }
    return {
      status: 201,
      body: { version, sizeBytes: size, createdAt, prunedVersions: pruned },
    };
  }

  /** `fetch` replacement for the ApiClient (same Response surface it uses). */
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    let body: unknown = undefined;
    if (typeof init?.body === 'string' && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = undefined;
      }
    }
    const reply = this.handle(init?.method ?? 'GET', url.pathname, body);
    const text =
      reply.status === 204 || reply.body === undefined
        ? ''
        : JSON.stringify(reply.body);
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' && text
            ? 'application/json'
            : null,
      },
      text: async () => text,
    } as unknown as Response;
  };
}
