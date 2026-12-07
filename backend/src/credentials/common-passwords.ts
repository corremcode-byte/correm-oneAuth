import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

let cache: ReadonlySet<string> | null = null;

/**
 * ~96k most common passwords (SecLists, NCSC list, MIT licence - see
 * data/common-passwords.LICENSE.txt), lower-cased. Bundled with the app:
 * no network call (no HIBP) at runtime. Loaded once, lazily.
 */
export function commonPasswords(): ReadonlySet<string> {
  if (!cache) {
    const file = join(import.meta.dirname, 'data', 'common-passwords.txt.gz');
    const text = gunzipSync(readFileSync(file)).toString('utf8');
    cache = new Set(
      text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    );
  }
  return cache;
}
