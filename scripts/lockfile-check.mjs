#!/usr/bin/env node
/**
 * Correm OneAuth lockfile integrity check (Phase 7, supply chain).
 * For backend/, frontend/ and mobile/:
 *  - package-lock.json exists and lockfileVersion >= 3
 *  - every installed package comes from https://registry.npmjs.org/ and has
 *    an sha512 integrity hash (no git / http / tarball-URL dependencies)
 *  - the dependency lists in package.json match the lockfile root entry
 *    (a stale lockfile means `npm ci` would install something else)
 *
 *   node scripts/lockfile-check.mjs        (from the repo root)
 *   npm run lockfile:check                 (from backend/)
 *
 * Exit code 1 on any problem. Only reads files; never runs npm.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PACKAGES = ['backend', 'frontend', 'mobile'];
const REGISTRY = 'https://registry.npmjs.org/';
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function checkLockfile(pkg, lock) {
  const problems = [];
  if (typeof lock.lockfileVersion !== 'number' || lock.lockfileVersion < 3) {
    problems.push(`lockfileVersion ${String(lock.lockfileVersion)} < 3`);
  }
  const packages = lock.packages ?? {};
  const root = packages[''];
  if (!root) {
    problems.push('lockfile has no root package entry');
  } else {
    for (const field of DEP_FIELDS) {
      const want = pkg[field] ?? {};
      const have = root[field] ?? {};
      for (const [name, spec] of Object.entries(want)) {
        if (have[name] !== spec) {
          problems.push(`${field}.${name}: package.json "${spec}" but lockfile "${have[name] ?? '(missing)'}"`);
        }
      }
      for (const name of Object.keys(have)) {
        if (!(name in want)) problems.push(`${field}.${name}: in the lockfile but not in package.json`);
      }
    }
  }
  let checked = 0;
  for (const [path, entry] of Object.entries(packages)) {
    if (path === '' || entry.link || entry.inBundle) continue;
    // Workspace folders (not under node_modules) are local code.
    if (!path.includes('node_modules/')) continue;
    checked += 1;
    if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(REGISTRY)) {
      problems.push(`${path}: resolved from "${entry.resolved ?? '(none)'}", not ${REGISTRY}`);
    }
    if (typeof entry.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(entry.integrity)) {
      problems.push(`${path}: missing or weak integrity hash`);
    }
  }
  return { problems, checked };
}

function main() {
  let failed = false;
  for (const name of PACKAGES) {
    const dir = join(ROOT, name);
    const lockPath = join(dir, 'package-lock.json');
    if (!existsSync(join(dir, 'package.json'))) {
      console.error(`${name}: package.json not found`);
      failed = true;
      continue;
    }
    if (!existsSync(lockPath)) {
      console.error(`${name}: package-lock.json is missing`);
      failed = true;
      continue;
    }
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    const { problems, checked } = checkLockfile(pkg, lock);
    for (const p of problems.slice(0, 50)) console.error(`${name}: ${p}`);
    if (problems.length > 50) console.error(`${name}: ... ${problems.length - 50} more`);
    console.error(
      `${name}: lockfileVersion ${lock.lockfileVersion}, ${checked} packages checked, ${problems.length} problem(s)`,
    );
    if (problems.length > 0) failed = true;
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
