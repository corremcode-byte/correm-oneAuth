/**
 * CSV for the audit export (RFC 4180, CRLF). Every cell is quoted; cells that
 * a spreadsheet would treat as a formula (= + - @ TAB CR, also after leading
 * spaces) get a leading apostrophe (OWASP "CSV injection").
 */
export const CSV_COLUMNS = [
  'occurred_at',
  'event_type',
  'result',
  'actor_type',
  'actor_id',
  'actor_email',
  'target_type',
  'target_id',
  'target_email',
  'device_id',
  'ip',
  'request_id',
  'metadata',
] as const;

const FORMULA_START = /^[\s]*[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  let text: string;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'object') text = JSON.stringify(value);
  else if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  )
    text = value.toString();
  else text = '';
  if (FORMULA_START.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function csvLine(values: unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

export const CSV_HEADER = csvLine([...CSV_COLUMNS]);
