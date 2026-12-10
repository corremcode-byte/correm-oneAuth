import { hasControlChars } from './text.js';

describe('hasControlChars', () => {
  it.each(['Work phone', 'Ünïcødé 名前', 'emoji 📱', ''])(
    'accepts printable text %j',
    (value) => {
      expect(hasControlChars(value)).toBe(false);
    },
  );

  it.each(['a\nb', 'tab\there', 'nul\u0000', 'del\u007f', '\u001b[31m'])(
    'rejects control characters in %j',
    (value) => {
      expect(hasControlChars(value)).toBe(true);
    },
  );
});
