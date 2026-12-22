// "Bad parts per 100 parts · whole plant": the weekly rate of every production line (muted) and of the
// whole plant (bold), up to the working date, with a dot where ClosedLoop opened a CAPA (red, the week
// its spike started) and where it proved a fix (green, the week it closed FIXED). Built by
// src/lib/trend.js; drawn like RateChart.jsx, in token colours only.

import React, { useState } from 'react';
import { Card, P, Small, Stack } from './ui.jsx';

const W = 960;
const H = 240;
const PAD = { left: 34, right: 16, top: 16, bottom: 26 };
const LINE_COLORS = [
  'var(--ds-chart-teal-bold, #2898BD)', 'var(--ds-chart-purple-bold, #8F7EE7)', 'var(--ds-chart-orange-bold, #F38A3F)',
  'var(--ds-chart-magenta-bold, #DA62AC)', 'var(--ds-chart-lime-bold, #82B536)', 'var(--ds-chart-gray-bold, #8590A2)',
];
const MARK = { detected: 'CAPA opened', fixed: 'Fix proved' };

const shortDate = (iso, year) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: year ? '2-digit' : undefined, timeZone: 'UTC',
});
const fmt = (v) => (v === null || v === undefined ? '–' : v.toFixed(1));

/** A polyline per run of weeks with a value, so a week with no parts leaves a gap. */
function segments(values, x, y) {
  const out = [];
  let cur = [];
  values.forEach((v, i) => {
    if (v === null) { if (cur.length) out.push(cur); cur = []; } else cur.push(`${x(i)},${y(v)}`);
  });
  if (cur.length) out.push(cur);
  return out;
}

export default function PlantTrendCard({ trend }) {
  const [hover, setHover] = useState(null); // { type: 'week', i } or { type: 'mark', m }
  const weeks = trend?.weeks ?? [];
  const lines = trend?.lines ?? [];
  const plant = trend?.plant ?? [];
  const markers = trend?.markers ?? [];

  const head = (
    <Stack gap="xs">
      <h3 className="cl-h3">Bad parts per 100 parts · whole plant</h3>
      <Small>Weekly, all stations. Dots mark when ClosedLoop opened a CAPA (red) and proved a fix (green).</Small>
    </Stack>
  );
  if (!weeks.length) {
    return (
      <Card>
        <Stack gap="md">{head}<P muted>No line data yet. Load the demo factory or import data.</P></Stack>
      </Card>
    );
  }

  const all = [...plant, ...lines.flatMap((l) => l.rates)].filter((v) => v !== null);
  const top = Math.max(...all, 0);
  const max = top * 1.15 || 1;
  const step = (W - PAD.left - PAD.right) / Math.max(1, weeks.length - 1);
  const x = (i) => PAD.left + (weeks.length === 1 ? (W - PAD.left - PAD.right) / 2 : i * step);
  const y = (v) => PAD.top + (1 - v / max) * (H - PAD.top - PAD.bottom);
  const ticks = [0, top / 2, top].map((v) => Math.round(v * 10) / 10).filter((v, i, a) => a.indexOf(v) === i);

  // Week labels: first, last and about five between, never crowding the ends.
  const every = Math.max(1, Math.ceil(weeks.length / 6));
  const labelAt = new Set([0, weeks.length - 1]);
  for (let i = every; i < weeks.length - every / 2; i += every) labelAt.add(i);

  // Several CAPAs in one week stack upwards from the plant point.
  const stackAt = new Map();
  const placed = markers.map((m) => {
    const n = stackAt.get(m.index) ?? 0;
    stackAt.set(m.index, n + 1);
    const base = plant[m.index] ?? 0;
    return { ...m, cx: x(m.index), cy: y(base) - n * 11, id: `${m.kind}-${m.key}-${m.index}` };
  });

  let tip = null;
  if (hover?.type === 'week') {
    const i = hover.i;
    tip = {
      at: x(i),
      text: `Week of ${shortDate(weeks[i], true)} · Whole plant ${fmt(plant[i])}${lines.map((l) => ` · ${l.id} ${fmt(l.rates[i])}`).join('')}`,
    };
  } else if (hover?.type === 'mark') {
    const m = hover.m;
    tip = { at: m.cx, text: `${m.key} · ${m.station} · ${MARK[m.kind]}, week of ${shortDate(m.week, true)}` };
  }
  const hi = hover?.type === 'week' ? hover.i : null;
  const opened = markers.filter((m) => m.kind === 'detected').length;
  const proved = markers.filter((m) => m.kind === 'fixed').length;

  return (
    <Card>
      <Stack gap="md">
        {head}
        <div className="cl-trend">
          <svg
            viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', overflow: 'visible', fontFamily: 'inherit' }}
            role="img"
            aria-label={`Bad parts per 100 parts made, weekly, for the whole plant and ${lines.length} line${lines.length === 1 ? '' : 's'}, `
              + `${shortDate(weeks[0], true)} to ${shortDate(weeks[weeks.length - 1], true)}. Latest week: ${fmt(plant[plant.length - 1])} for the whole plant. `
              + `${opened} CAPA${opened === 1 ? '' : 's'} opened and ${proved} fix${proved === 1 ? '' : 'es'} proved are marked.`}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="cl-c-grid" />
                <text x={PAD.left - 8} y={y(t) + 3} textAnchor="end" className="cl-c-label cl-t-label">{t}</text>
              </g>
            ))}
            {weeks.map((w, i) => labelAt.has(i) && (
              <text key={w} x={x(i)} y={H - 6} textAnchor={i === weeks.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'} className="cl-c-label cl-t-label">
                {shortDate(w, i === 0 || i === weeks.length - 1)}
              </text>
            ))}
            {lines.map((l, li) => segments(l.rates, x, y).map((pts) => (
              <polyline key={`${l.id}-${pts[0]}`} points={pts.join(' ')} className="cl-t-line" style={{ stroke: LINE_COLORS[li % LINE_COLORS.length] }} />
            )))}
            {segments(plant, x, y).map((pts) => <polyline key={`plant-${pts[0]}`} points={pts.join(' ')} className="cl-t-plant" />)}
            {hi !== null && <line x1={x(hi)} x2={x(hi)} y1={PAD.top} y2={H - PAD.bottom} className="cl-c-cross" pointerEvents="none" />}
            {hi !== null && plant[hi] !== null && <circle cx={x(hi)} cy={y(plant[hi])} r="4" className="cl-c-dot" pointerEvents="none" />}
            {weeks.map((w, i) => (
              <rect
                key={`hit-${w}`} x={x(i) - step / 2} y={0} width={step} height={H} className="cl-c-hit"
                onMouseEnter={() => setHover({ type: 'week', i })} onMouseLeave={() => setHover(null)}
              />
            ))}
            {placed.map((m) => {
              const label = `${m.key}, ${m.station}: ${MARK[m.kind]}, week of ${shortDate(m.week, true)}`;
              const on = hover?.type === 'mark' && hover.m.id === m.id;
              return (
                <g
                  key={m.id} tabIndex={0} role="img" aria-label={label} className="cl-t-mark"
                  onMouseEnter={() => setHover({ type: 'mark', m })} onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover({ type: 'mark', m })} onBlur={() => setHover(null)}
                >
                  {on && <circle cx={m.cx} cy={m.cy} r="9" className="cl-t-ring" />}
                  <circle cx={m.cx} cy={m.cy} r="5.5" className={m.kind === 'fixed' ? 'cl-t-fixed' : 'cl-t-opened'} />
                </g>
              );
            })}
          </svg>
          {tip && (
            <div
              role="tooltip" className="cl-tooltip cl-t-tip"
              // Anchored on the side with room, so a long line never runs off the card.
              style={tip.at / W > 0.5 ? { right: `${Math.max(0, 100 - (tip.at / W) * 100 - 2)}%` } : { left: `${Math.max(0, (tip.at / W) * 100 - 2)}%` }}
            >
              {tip.text}
            </div>
          )}
        </div>
        <ul className="cl-legend" aria-label="Legend">
          <li><span className="cl-legend-line plant" />Whole plant</li>
          {lines.map((l, li) => (
            <li key={l.id}><span className="cl-legend-line" style={{ background: LINE_COLORS[li % LINE_COLORS.length] }} />{l.id}</li>
          ))}
          <li><span className="cl-legend-dot opened" />CAPA opened</li>
          <li><span className="cl-legend-dot fixed" />Fix proved</li>
        </ul>
      </Stack>
    </Card>
  );
}
