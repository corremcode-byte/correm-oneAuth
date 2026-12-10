#!/usr/bin/env node
/**
 * Correm OneAuth secret scan (Phase 7). Gitleaks-style regex rules over every
 * file git would commit: tracked files + untracked files that are not
 * ignored. Exit code 1 when anything is found (use it in CI / pre-commit).
 *
 *   node scripts/secret-scan.mjs            (from the repo root)
 *   npm run secrets:scan                    (from backend/)
 *
 * False positive? Put `secret-scan:allow` in a comment on the same line (or
 * on the line above) and explain why in that comment. Findings print the
 * file, line and rule but never the matched value.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = 2 * 1024 * 1024;
const ALLOW_MARKER = 'secret-scan:allow';

/** Rules adapted from the gitleaks default config (names kept similar). */
export const RULES = [
  {
    id: 'private-key',
    // A PEM private key block with real base64 content on the next line.
    regex: /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY( BLOCK)?-----\s*[A-Za-z0-9+/=]{40,}/,
    multiline: true,
  },
  { id: 'aws-access-key-id', regex: /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/ },
  {
    id: 'aws-secret-access-key',
    regex: /aws(.{0,20})?(secret|private)?(.{0,20})?['"=:\s][0-9a-zA-Z/+]{40}\b/i,
  },
  { id: 'github-token', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{82})\b/ },
  { id: 'gitlab-token', regex: /\bglpat-[A-Za-z0-9_-]{20}\b/ },
  { id: 'gcp-api-key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'gcp-service-account', regex: /"private_key"\s*:\s*"-----BEGIN [A-Z ]*PRIVATE KEY-----\\n[A-Za-z0-9+/]{20,}/ },
  { id: 'slack-token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { id: 'slack-webhook', regex: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9+/]{40,}/ },
  { id: 'stripe-secret-key', regex: /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}\b/ },
  { id: 'npm-token', regex: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { id: 'sendgrid-api-key', regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/ },
  { id: 'anthropic-api-key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'openai-api-key', regex: /\bsk-(?:proj-)?[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/ },
  { id: 'expo-access-token', regex: /\bEXPO_TOKEN\s*=\s*[A-Za-z0-9_-]{30,}/ },
  {
    id: 'jwt',
    // Signature >= 40 chars: every real JWS algorithm (HS256 = 43) is longer,
    // so short made-up test tokens ("...c2lnbmF0dXJl") are not reported.
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{40,}/,
  },
  {
    id: 'url-with-password',
    // URL with user + password before the host, password not a placeholder.
    regex: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`]+:([^\s@'"`$<{]{8,})@[^\s'"`]+/i,
    // localhost-style dev URLs with the documented dev passwords are fine.
    ignore: (match) => /@(localhost|127\.0\.0\.1|postgres|valkey|redis|mailpit)[:/]/i.test(match),
  },
  {
    id: 'generic-secret-assignment',
    // KEY=value in env-like files, value long + high entropy.
    regex: /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|PRIVATE_KEY|KEK|PEPPER)[A-Z0-9_]*\s*=\s*['"]?([^\s'"#]{16,})/,
    onlyFiles: /(^|\/)\.env(\.[^/]*)?$|\.(ya?ml|toml|ini|properties|sh|ps1)$/,
    entropy: 3.5,
  },
];

/** Files that must never be committed, whatever they contain. */
const FORBIDDEN_FILES = [
  { id: 'env-file', regex: /(^|\/)\.env(\.(?!example$)[^/]+)?$/ },
  { id: 'key-file', regex: /\.(pem|p8|p12|pfx|key|jks|keystore)$/i },
  { id: 'service-account', regex: /(service[-_]?account|google-services|GoogleService-Info)[^/]*\.(json|plist)$/i },
];

const SKIP_FILES = [/(^|\/)package-lock\.json$/, /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|pdf|mp4|jar)$/i];

function shannon(value) {
  const counts = new Map();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / value.length) * Math.log2(n / value.length);
  return h;
}

function gitFiles(cwd) {
  const run = (args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean);
  return [...new Set([...run(['ls-files', '-z']), ...run(['ls-files', '-z', '--others', '--exclude-standard'])])];
}

function allowed(lines, index) {
  return lines[index]?.includes(ALLOW_MARKER) || (index > 0 && lines[index - 1]?.includes(ALLOW_MARKER));
}

export function scanText(path, text) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (const rule of RULES) {
    if (rule.onlyFiles && !rule.onlyFiles.test(path)) continue;
    if (rule.multiline) {
      const re = new RegExp(rule.regex.source, `${rule.regex.flags.replace('g', '')}g`);
      for (const m of text.matchAll(re)) {
        const line = text.slice(0, m.index).split(/\r?\n/).length - 1;
        if (!allowed(lines, line)) findings.push({ path, line: line + 1, rule: rule.id });
      }
      continue;
    }
    lines.forEach((content, i) => {
      const m = rule.regex.exec(content);
      if (!m) return;
      if (rule.ignore?.(m[0])) return;
      if (rule.entropy && shannon(m[1] ?? m[0]) < rule.entropy) return;
      if (allowed(lines, i)) return;
      findings.push({ path, line: i + 1, rule: rule.id });
    });
  }
  return findings;
}

export function scanRepository(root = ROOT) {
  const findings = [];
  const files = gitFiles(root);
  let scanned = 0;
  for (const file of files) {
    const path = file.replace(/\\/g, '/');
    const forbidden = FORBIDDEN_FILES.find((f) => f.regex.test(path));
    if (forbidden) findings.push({ path, line: 0, rule: forbidden.id });
    if (SKIP_FILES.some((re) => re.test(path))) continue;
    let size;
    try {
      size = statSync(join(root, file)).size;
    } catch {
      continue; // deleted in the working tree
    }
    if (size > MAX_BYTES) continue;
    const buf = readFileSync(join(root, file));
    if (buf.includes(0)) continue; // binary
    scanned += 1;
    findings.push(...scanText(path, buf.toString('utf8')));
  }
  return { findings, scanned, total: files.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, scanned, total } = scanRepository();
  for (const f of findings) {
    console.error(`${relative(ROOT, join(ROOT, f.path)).replace(/\\/g, '/')}:${f.line}  ${f.rule}`);
  }
  console.error(
    `secret-scan: ${scanned} text files scanned (${total} candidate files), ${findings.length} finding(s)`,
  );
  process.exit(findings.length > 0 ? 1 : 0);
}
