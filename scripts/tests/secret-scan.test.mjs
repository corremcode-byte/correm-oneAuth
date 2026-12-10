// node --test scripts/tests   (or: cd backend && npm run scripts:test)
// Fake secrets are assembled at runtime so this file itself scans clean.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanText } from '../secret-scan.mjs';

const join = (...parts) => parts.join('');
const rules = (path, text) => scanText(path, text).map((f) => f.rule);

test('finds the common credential formats', () => {
  const pem = join('-----BEGIN ', 'PRIVATE KEY-----\n', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7', '\n-----END');
  assert.deepEqual(rules('a.ts', pem), ['private-key']);
  assert.deepEqual(rules('a.ts', `const k = '${join('AKIA', 'IOSFODNN7EXAMPLE')}';`), ['aws-access-key-id']);
  assert.deepEqual(rules('a.ts', `t=${join('ghp_', 'a'.repeat(36))}`), ['github-token']);
  assert.deepEqual(rules('a.ts', `k=${join('AIza', 'b'.repeat(35))}`), ['gcp-api-key']);
  assert.deepEqual(rules('a.ts', join('x = "', 'sk_', 'live_', 'c'.repeat(24), '"')), ['stripe-secret-key']);
  const jwt = join('eyJhbGciOiJFUzI1NiJ9', '.eyJzdWIiOiIxMjM0NTY3ODkwIn0.', 'd'.repeat(86));
  assert.deepEqual(rules('a.ts', jwt), ['jwt']);
  assert.deepEqual(rules('a.ts', join('postgres://admin:', 'Sup3rS3cretPw', '@db.prod.example.com/x')), [
    'url-with-password',
  ]);
});

test('env-style assignments: only long high-entropy values, only in env-like files', () => {
  const line = join('JWT_', 'SECRET=', 'q8Zr2LmX9vT4kP1sW7yN3bH6');
  assert.deepEqual(rules('deploy/.env.production', line), ['generic-secret-assignment']);
  assert.deepEqual(rules('src/a.ts', line), []);
  assert.deepEqual(rules('.env.example', 'JWT_SECRET='), []);
  assert.deepEqual(rules('.env.example', 'JWT_SECRET=aaaaaaaaaaaaaaaaaaaa'), []);
});

test('ignores dev URLs, short test tokens and allow-listed lines', () => {
  assert.deepEqual(rules('a.ts', 'postgresql://oneauth:oneauth-dev-pw@localhost:5442/oneauth'), []);
  assert.deepEqual(rules('a.ts', "const t = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';"), []);
  const flagged = `k=${join('AIza', 'e'.repeat(35))}`;
  assert.deepEqual(rules('a.ts', `${flagged} // secret-scan:allow (documented fixture)`), []);
  assert.deepEqual(rules('a.ts', `// secret-scan:allow (next line)\n${flagged}`), []);
});

test('reports the line number but never the value', () => {
  const [finding] = scanText('a.ts', `one\ntwo ${join('ghp_', 'f'.repeat(36))}`);
  assert.deepEqual(finding, { path: 'a.ts', line: 2, rule: 'github-token' });
});
