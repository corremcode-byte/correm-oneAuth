import type { ReactNode } from 'react';
import { Button } from './Button';

/** Data table (Stitch table-standard): header row on surface-low, 1px dividers. */
export function DataTable({
  caption,
  columns,
  children,
}: {
  caption: string;
  columns: Array<{ key: string; label: ReactNode; className?: string }>;
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto rounded-card border border-outline-variant bg-surface-lowest dark:bg-surface-low">
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-outline-variant bg-surface-low dark:bg-surface-container">
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={`px-6 py-3 text-label-md text-on-surface-variant ${c.className ?? ''}`}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-outline-variant">{children}</tbody>
      </table>
    </div>
  );
}

export function Td({
  children,
  className = '',
  mono = false,
}: {
  children: ReactNode;
  className?: string;
  mono?: boolean;
}) {
  return (
    <td
      className={`px-6 py-3.5 ${mono ? 'font-mono text-mono-sm text-on-surface-variant' : 'text-body-md text-on-surface'} ${className}`}
    >
      {children}
    </td>
  );
}

/** Cursor pagination: "Load more" (doc: admin lists use cursors). */
export function LoadMore({
  hasMore,
  onLoadMore,
  loading,
}: {
  hasMore: boolean;
  onLoadMore: () => unknown;
  loading?: boolean;
}) {
  if (!hasMore) return null;
  return (
    <div className="flex justify-center">
      <Button variant="secondary" onClick={onLoadMore} loading={loading}>
        Load more
      </Button>
    </div>
  );
}
