import { useId } from 'react';
import type { DailyPoint } from '../api/types';
import { formatDate } from '../lib/format';

const W = 720;
const H = 240;
const PAD = { top: 16, right: 16, bottom: 28, left: 40 };

function path(points: Array<[number, number]>): string {
  return points
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');
}

/**
 * 30-day approvals vs denials (Stitch: area-gradient line chart). Plain SVG,
 * no chart library; a visually hidden table carries the same data for
 * screen readers.
 */
export function ApprovalsChart({ series }: { series: DailyPoint[] }) {
  const gradientId = useId();
  const max = Math.max(1, ...series.map((p) => Math.max(p.approvals, p.denials)));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (series.length <= 1 ? 0 : (i / (series.length - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const approvals = series.map((p, i) => [x(i), y(p.approvals)] as [number, number]);
  const denials = series.map((p, i) => [x(i), y(p.denials)] as [number, number]);
  const area = `${path(approvals)} L${x(series.length - 1).toFixed(1)},${(PAD.top + innerH).toFixed(1)} L${PAD.left},${(PAD.top + innerH).toFixed(1)} Z`;
  const ticks = [0, Math.round(max / 2), max];
  const labelEvery = Math.max(1, Math.ceil(series.length / 6));

  return (
    <figure className="flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Approvals and denials per day for the last ${series.length} days`}
        className="h-auto w-full"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--oa-chart-approvals)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--oa-chart-approvals)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(t)}
              y2={y(t)}
              stroke="var(--oa-outline-variant)"
              strokeWidth="1"
            />
            <text
              x={PAD.left - 8}
              y={y(t) + 4}
              textAnchor="end"
              fontSize="11"
              fill="var(--oa-on-surface-variant)"
            >
              {t}
            </text>
          </g>
        ))}
        {series.length > 0 ? (
          <>
            <path d={area} fill={`url(#${gradientId})`} />
            <path
              d={path(approvals)}
              fill="none"
              stroke="var(--oa-chart-approvals)"
              strokeWidth="2"
            />
            <path
              d={path(denials)}
              fill="none"
              stroke="var(--oa-chart-denials)"
              strokeWidth="2"
              strokeDasharray="4 3"
            />
          </>
        ) : null}
        {series.map((p, i) =>
          i % labelEvery === 0 || i === series.length - 1 ? (
            <text
              key={p.day}
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              fontSize="11"
              fill="var(--oa-on-surface-variant)"
            >
              {formatDate(`${p.day}T00:00:00Z`).replace(/, \d{4}$/, '')}
            </text>
          ) : null,
        )}
      </svg>
      <table className="sr-only">
        <caption>Approvals and denials per day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Approvals</th>
            <th scope="col">Denials</th>
          </tr>
        </thead>
        <tbody>
          {series.map((p) => (
            <tr key={p.day}>
              <td>{p.day}</td>
              <td>{p.approvals}</td>
              <td>{p.denials}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
