// A small hand-drawn SVG line chart for one series of dated numbers.
import { useState } from 'react';
import type { Series } from '../../shared/types.ts';
import { fmtNumber, shortDate } from './ui.tsx';

const W = 340;
const H = 130;
const PAD = { l: 34, r: 10, t: 10, b: 22 };

export function SeriesChart({ series }: { series: Series }) {
  const pts = [...series.points].sort((a, b) => a.date.localeCompare(b.date));
  const [hover, setHover] = useState<number | null>(null);
  if (pts.length === 0) return null;
  const t0 = new Date(pts[0].date + 'T12:00:00').getTime();
  const t1 = new Date(pts[pts.length - 1].date + 'T12:00:00').getTime();
  let vmin = Math.min(...pts.map((p) => p.value));
  let vmax = Math.max(...pts.map((p) => p.value));
  if (vmin === vmax) {
    vmin -= 1;
    vmax += 1;
  }
  const pad = (vmax - vmin) * 0.1;
  vmin -= pad;
  vmax += pad;
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (d: string) => (t1 === t0 ? PAD.l + iw / 2 : PAD.l + ((new Date(d + 'T12:00:00').getTime() - t0) / (t1 - t0)) * iw);
  const y = (v: number) => PAD.t + ih - ((v - vmin) / (vmax - vmin)) * ih;
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const unit = series.unit ?? '';
  const shown = hover === null ? null : pts[hover];
  const ticks = [vmin + pad, (vmin + vmax) / 2, vmax - pad];
  return (
    <figure className="chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Line chart of ${unit || 'values'} over time, ${pts.length} points, from ${fmtNumber(pts[0].value)} to ${fmtNumber(pts[pts.length - 1].value)}`}
        onMouseLeave={() => setHover(null)}
      >
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="grid" />
            <text x={PAD.l - 5} y={y(v) + 3} textAnchor="end" className="axis">
              {fmtNumber(v)}
            </text>
          </g>
        ))}
        <text x={PAD.l} y={H - 6} className="axis">
          {shortDate(pts[0].date)}
        </text>
        {pts.length > 1 && (
          <text x={W - PAD.r} y={H - 6} textAnchor="end" className="axis">
            {shortDate(pts[pts.length - 1].date)}
          </text>
        )}
        {pts.length > 1 && <path d={path} className="line" />}
        {pts.map((p, i) => (
          <g key={p.entryId}>
            <circle cx={x(p.date)} cy={y(p.value)} r={14} fill="transparent" onMouseEnter={() => setHover(i)} />
            <circle
              cx={x(p.date)}
              cy={y(p.value)}
              r={hover === i ? 5 : 3.2}
              className="dot"
              tabIndex={0}
              aria-label={`${shortDate(p.date)}: ${fmtNumber(p.value)} ${unit}. ${p.text}`}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            />
          </g>
        ))}
      </svg>
      <figcaption aria-live="polite">
        {shown ? (
          <>
            <strong>
              {fmtNumber(shown.value)} {unit}
            </strong>{' '}
            on {shortDate(shown.date)}
            {shown.text ? ` — ${shown.text}` : ''}
          </>
        ) : (
          <span className="muted">
            {unit ? `Unit: ${unit}. ` : ''}
            {pts.length} {pts.length === 1 ? 'point' : 'points'}. Hover a point for its value.
          </span>
        )}
      </figcaption>
    </figure>
  );
}
