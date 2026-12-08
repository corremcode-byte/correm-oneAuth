import type { AccountSummary } from './types';

/** Case- and accent-insensitive form used for search and duplicate checks. */
export function foldText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Accounts whose issuer or account name contains every word of `query`. */
export function filterAccounts(accounts: readonly AccountSummary[], query: string): AccountSummary[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...accounts];
  return accounts.filter((a) => {
    const haystack = `${foldText(a.issuer)} ${foldText(a.accountName)}`;
    return words.every((w) => haystack.includes(w));
  });
}

/** Returns `ids` with the item at `from` moved to `to` (bounds clamped). */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const out = [...items];
  if (from < 0 || from >= out.length) return out;
  const target = Math.max(0, Math.min(out.length - 1, to));
  const [item] = out.splice(from, 1);
  out.splice(target, 0, item!);
  return out;
}

/** Drag-to-reorder: row index after dragging `dy` points (fixed-ish rows). */
export function dragTargetIndex(from: number, dy: number, rowHeight: number, count: number): number {
  if (count <= 0) return 0;
  if (!(rowHeight > 0) || !Number.isFinite(dy)) return from;
  const target = from + Math.round(dy / rowHeight);
  return Math.max(0, Math.min(count - 1, target));
}
