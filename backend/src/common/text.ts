/**
 * True when the text contains ASCII control characters (U+0000-U+001F,
 * U+007F). User-provided names / notes end up in emails and admin screens.
 */
export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
