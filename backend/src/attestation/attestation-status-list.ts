import { X509Certificate } from 'node:crypto';

/**
 * Android key attestation certificate revocation status list (verified
 * 2026-12-10 against developer.android.com/privacy-and-security/
 * security-key-attestation, "Certificate revocation status list"):
 *  - URL: https://android.googleapis.com/attestation/status
 *  - `{ "entries": { "<serial>": { "status": "REVOKED" | "SUSPENDED",
 *      "reason"?, "expires"?, "comment"? } } }`
 *  - key = the certificate's serialNumber INTEGER as lowercase hex with
 *    leading zeros stripped (all-digit keys are still HEX, not decimal);
 *  - EVERY certificate of the chain must be checked;
 *  - the response's Cache-Control decides how often to refresh.
 */
export const DEFAULT_ATTESTATION_STATUS_URL =
  'https://android.googleapis.com/attestation/status';

export interface StatusEntry {
  status: 'REVOKED' | 'SUSPENDED';
  reason?: string;
  expires?: string;
}

export type RevocationCheck =
  | { state: 'ok'; stale: boolean }
  | { state: 'revoked'; serials: string[]; stale: boolean }
  | { state: 'unavailable' };

/** Hex serial as Node prints it (upper case, maybe leading zeros) -> list key. */
export function serialKey(serialHex: string): string {
  const clean = serialHex.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length === 0) return '0';
  return BigInt(`0x${clean}`).toString(16);
}

/** Validates the list shape; unknown / malformed entries are ignored. */
export function parseStatusList(json: unknown): Map<string, StatusEntry> {
  if (
    typeof json !== 'object' ||
    json === null ||
    typeof (json as { entries?: unknown }).entries !== 'object' ||
    (json as { entries?: unknown }).entries === null
  ) {
    throw new Error('status list: no entries object');
  }
  const entries = new Map<string, StatusEntry>();
  for (const [key, raw] of Object.entries(
    (json as { entries: Record<string, unknown> }).entries,
  )) {
    if (!/^[0-9a-f]+$/.test(key) || typeof raw !== 'object' || raw === null)
      continue;
    const status = (raw as { status?: unknown }).status;
    if (status !== 'REVOKED' && status !== 'SUSPENDED') continue;
    const reason = (raw as { reason?: unknown }).reason;
    const expires = (raw as { expires?: unknown }).expires;
    entries.set(key.replace(/^0+(?=.)/, ''), {
      status,
      ...(typeof reason === 'string' ? { reason } : {}),
      ...(typeof expires === 'string' ? { expires } : {}),
    });
  }
  return entries;
}

/** `max-age` seconds from a Cache-Control header, or null. */
export function maxAgeSeconds(cacheControl: string | null): number | null {
  const match = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cacheControl ?? '');
  return match ? Number(match[1]) : null;
}

export interface StatusListOptions {
  url: string;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  maxBytes?: number;
}

const DEFAULT_TTL_S = 3600; // no Cache-Control: refresh hourly
const MAX_TTL_S = 24 * 3600; // never trust one copy longer than a day ...
const MAX_STALE_MS = 7 * 24 * 3600 * 1000; // ... unless refresh keeps failing
const RETRY_AFTER_FAILURE_MS = 60_000;

/**
 * Cached client for the status list: one in-flight fetch, Cache-Control
 * max-age (default 1 h, capped at 24 h), a stale copy is used for up to
 * 7 days when the refresh fails, then the list is "unavailable" (the
 * caller applies the attestation mode: monitor fail-open, enforce fail-closed).
 */
export class AttestationStatusList {
  private cache: {
    entries: Map<string, StatusEntry>;
    fetchedAt: number;
    freshUntil: number;
  } | null = null;
  private inFlight: Promise<void> | null = null;
  /** After a failed refresh, wait before trying again (no hammering). */
  private retryAfter = 0;

  constructor(private readonly options: StatusListOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Checks every certificate (leaf + intermediates) of a base64 DER chain. */
  async checkChain(chainBase64: readonly string[]): Promise<RevocationCheck> {
    const serials: string[] = [];
    for (const der of chainBase64) {
      try {
        serials.push(
          serialKey(new X509Certificate(Buffer.from(der, 'base64')).serialNumber),
        );
      } catch {
        // Unparseable certificates already fail the chain verification.
      }
    }
    return this.check(serials);
  }

  async check(serials: readonly string[]): Promise<RevocationCheck> {
    await this.refreshIfNeeded();
    const cache = this.cache;
    if (!cache || this.now() - cache.fetchedAt > MAX_STALE_MS) {
      return { state: 'unavailable' };
    }
    const stale = this.now() >= cache.freshUntil;
    const revoked = serials.filter((s) => cache.entries.has(serialKey(s)));
    return revoked.length > 0
      ? { state: 'revoked', serials: revoked, stale }
      : { state: 'ok', stale };
  }

  private async refreshIfNeeded(): Promise<void> {
    if (this.cache && this.now() < this.cache.freshUntil) return;
    if (this.now() < this.retryAfter) return;
    this.inFlight ??= this.fetchList().finally(() => {
      this.inFlight = null;
    });
    await this.inFlight;
  }

  private async fetchList(): Promise<void> {
    const doFetch = this.options.fetch ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.options.timeoutMs ?? 5000,
    );
    // Assume failure until the new copy is stored.
    this.retryAfter = this.now() + RETRY_AFTER_FAILURE_MS;
    try {
      const response = await doFetch(this.options.url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return;
      const text = await response.text();
      if (text.length > (this.options.maxBytes ?? 5 * 1024 * 1024)) return;
      const entries = parseStatusList(JSON.parse(text) as unknown);
      const ttl = Math.min(
        maxAgeSeconds(response.headers.get('cache-control')) ?? DEFAULT_TTL_S,
        MAX_TTL_S,
      );
      const now = this.now();
      this.cache = { entries, fetchedAt: now, freshUntil: now + ttl * 1000 };
      this.retryAfter = 0;
    } catch {
      // Network error / timeout / bad JSON: keep the previous (stale) copy.
    } finally {
      clearTimeout(timer);
    }
  }
}
