// "Bad parts per 100": one station's weekly rate with the normal range (p-chart band: the baseline
// rate ± 3σ for that week's parts). One series, so no legend: the caption names the band and the
// red points, and every point has a tooltip with its numbers.

import React, { useState } from 'react';
import { token } from './ui.jsx';

const W = 320;
const H = 150;
const PAD = { left: 26, right: 18, top: 10, bottom: 22 };

export default function RateChart({ points }) {
  const [hover, setHover] = useState(null);
  if (!points?.length) return null;
  const per100 = (r) => r * 100;
  const max = Math.max(...points.map((p) => Math.max(per100(p.rate), p.upper === null ? 0 : per100(p.upper)))) * 1.1 || 1;
  const x = (i) => PAD.left + (points.length === 1 ? 0 : (i * (W - PAD.left - PAD.right)) / (points.length - 1));
  const y = (v) => PAD.top + (1 - v / max) * (H - PAD.top - PAD.bottom);
  const band = points.every((p) => p.upper !== null)
    ? [...points.map((p, i) => `${x(i)},${y(per100(p.upper))}`), ...points.map((p, i) => `${x(i)},${y(per100(p.lower))}`).reverse()].join(' ')
    : null;
  const ticks = [0, max / 2 / 1.1, max / 1.1].map((v) => Math.round(v * 10) / 10);
  const labelAt = new Set([0, points.length - 1, points.findIndex((p) => p.outside)].filter((i) => i >= 0));
  const subtle = token('color.text.subtlest');
  const h = hover === null ? null : points[hover];

  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Bad parts per 100 by week, with the normal range">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke={token('color.border')} strokeWidth="1" />
            <text x={PAD.left - 6} y={y(t) + 3} textAnchor="end" fontSize="9" fill={subtle}>{t}</text>
          </g>
        ))}
        {band && <polygon points={band} fill={token('color.background.neutral')} />}
        <polyline
          points={points.map((p, i) => `${x(i)},${y(per100(p.rate))}`).join(' ')}
          fill="none" stroke={token('color.chart.brand')} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
        />
        {points.map((p, i) => (
          <g key={p.week}>
            {p.outside && <circle cx={x(i)} cy={y(per100(p.rate))} r="4.5" fill={token('color.chart.danger.bold')} stroke={token('elevation.surface.raised')} strokeWidth="2" />}
            {hover === i && !p.outside && <circle cx={x(i)} cy={y(per100(p.rate))} r="4" fill={token('color.chart.brand')} stroke={token('elevation.surface.raised')} strokeWidth="2" />}
            {labelAt.has(i) && <text x={x(i)} y={H - 6} textAnchor={i === points.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'} fontSize="9" fill={subtle}>{p.label}</text>}
            <rect
              x={x(i) - (W - PAD.left - PAD.right) / Math.max(1, points.length - 1) / 2} y={0}
              width={(W - PAD.left - PAD.right) / Math.max(1, points.length - 1)} height={H}
              fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            >
              <title>{`${p.label}: ${per100(p.rate).toFixed(1)} per 100${p.outside ? ', outside the normal range' : ''}`}</title>
            </rect>
          </g>
        ))}
        {h && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} stroke={token('color.border.bold')} strokeWidth="1" pointerEvents="none" />}
      </svg>
      {h && (
        <div
          role="tooltip"
          style={{
            position: 'absolute', top: 0, left: `${Math.min(70, (x(hover) / W) * 100)}%`, pointerEvents: 'none',
            background: token('color.background.neutral.bold'), color: token('color.text.inverse'), font: token('font.body.small'),
            padding: `${token('space.050')} ${token('space.100')}`, borderRadius: token('radius.small'), whiteSpace: 'nowrap',
          }}
        >
          {h.label} · {per100(h.rate).toFixed(1)} per 100{h.upper !== null ? ` · normal up to ${per100(h.upper).toFixed(1)}` : ''}
        </div>
      )}
    </div>
  );
}
