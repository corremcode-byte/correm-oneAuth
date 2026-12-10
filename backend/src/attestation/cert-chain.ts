import { X509Certificate } from 'node:crypto';

/**
 * X.509 chain verification against pinned trust anchors (Phase 7).
 * `chain` is leaf first. Every certificate must be signed by the next one,
 * be inside its validity period, and the last one must either BE a pinned
 * root (same DER) or be signed by a pinned root. Intermediates must be CAs.
 */
export interface ChainResult {
  ok: boolean;
  reason?: string;
  certs: X509Certificate[];
}

export function parseCertificates(
  base64OrDer: Array<string | Buffer>,
): X509Certificate[] {
  return base64OrDer.map(
    (c) =>
      new X509Certificate(typeof c === 'string' ? Buffer.from(c, 'base64') : c),
  );
}

export function pemsToCertificates(pems: readonly string[]): X509Certificate[] {
  return pems.map((pem) => new X509Certificate(pem));
}

function inValidity(cert: X509Certificate, now: Date): boolean {
  return (
    new Date(cert.validFrom).getTime() <= now.getTime() &&
    now.getTime() <= new Date(cert.validTo).getTime()
  );
}

export function verifyChain(
  chain: X509Certificate[],
  roots: X509Certificate[],
  now: Date = new Date(),
): ChainResult {
  if (chain.length === 0)
    return { ok: false, reason: 'empty_chain', certs: chain };
  if (chain.length > 10)
    return { ok: false, reason: 'chain_too_long', certs: chain };
  for (let i = 0; i < chain.length; i += 1) {
    const cert = chain[i] as X509Certificate;
    if (!inValidity(cert, now))
      return {
        ok: false,
        reason: `certificate_${i}_expired_or_not_yet_valid`,
        certs: chain,
      };
    const issuer = chain[i + 1];
    if (issuer) {
      if (!issuer.ca)
        return {
          ok: false,
          reason: `certificate_${i + 1}_not_a_ca`,
          certs: chain,
        };
      if (!cert.checkIssued(issuer) || !cert.verify(issuer.publicKey)) {
        return {
          ok: false,
          reason: `certificate_${i}_bad_signature`,
          certs: chain,
        };
      }
    }
  }
  const top = chain[chain.length - 1] as X509Certificate;
  const anchored = roots.some((root) => {
    if (top.raw.equals(root.raw)) return true;
    return (
      top.checkIssued(root) &&
      top.verify(root.publicKey) &&
      inValidity(root, now)
    );
  });
  return anchored
    ? { ok: true, certs: chain }
    : { ok: false, reason: 'untrusted_root', certs: chain };
}
