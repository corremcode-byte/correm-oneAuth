import { CSV_COLUMNS, CSV_HEADER, csvCell, csvLine } from './csv.js';

describe('audit CSV', () => {
  it('quotes every cell and doubles quotes (RFC 4180)', () => {
    expect(csvCell('plain')).toBe('"plain"');
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
    expect(csvCell(42)).toBe('"42"');
  });

  it.each([
    ['=HYPERLINK("http://evil")', `"'=HYPERLINK(""http://evil"")"`],
    ['+1+1', `"'+1+1"`],
    ['-2+3', `"'-2+3"`],
    ['@SUM(A1)', `"'@SUM(A1)"`],
    ['\tTAB', `"'\tTAB"`],
    ['\rCR', `"'\rCR"`],
    ['  =1+1', `"'  =1+1"`],
  ])('neutralises formula %j', (value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });

  it('header + CRLF lines', () => {
    expect(CSV_HEADER).toBe(
      `${CSV_COLUMNS.map((c) => `"${c}"`).join(',')}\r\n`,
    );
    expect(csvLine(['a', null, '=x'])).toBe(`"a","","'=x"\r\n`);
  });
});
