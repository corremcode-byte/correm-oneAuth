import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkLockfile } from '../lockfile-check.mjs';

const pkg = { dependencies: { a: '^1.0.0' }, devDependencies: { b: '2.0.0' } };
const entry = (name, version) => ({
  version,
  resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
  integrity: `sha512-${'A'.repeat(86)}==`,
});
const good = () => ({
  lockfileVersion: 3,
  packages: {
    '': { name: 'x', dependencies: { a: '^1.0.0' }, devDependencies: { b: '2.0.0' } },
    'node_modules/a': entry('a', '1.2.0'),
    'node_modules/b': entry('b', '2.0.0'),
    'node_modules/linked': { link: true },
  },
});

test('a consistent v3 registry lockfile passes', () => {
  assert.deepEqual(checkLockfile(pkg, good()), { problems: [], checked: 2 });
});

test('old lockfile versions fail', () => {
  const lock = { ...good(), lockfileVersion: 2 };
  assert.match(checkLockfile(pkg, lock).problems[0], /lockfileVersion 2 < 3/);
});

test('non-registry sources and missing / weak integrity fail', () => {
  const lock = good();
  lock.packages['node_modules/a'].resolved = 'git+https://github.com/evil/a.git';
  lock.packages['node_modules/b'].integrity = 'sha1-abc';
  const { problems } = checkLockfile(pkg, lock);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /not https:\/\/registry\.npmjs\.org/);
  assert.match(problems[1], /integrity/);
});

test('package.json and lockfile root must list the same dependencies', () => {
  const { problems } = checkLockfile(
    { dependencies: { a: '^1.1.0', c: '1.0.0' }, devDependencies: { b: '2.0.0' } },
    good(),
  );
  assert.deepEqual(problems, [
    'dependencies.a: package.json "^1.1.0" but lockfile "^1.0.0"',
    'dependencies.c: package.json "1.0.0" but lockfile "(missing)"',
  ]);
});
