import { useState } from 'react';
import { formatDayShort, weekdayOf, type DayCount } from '@gum/stats';

const W = 340;
const H = 168;
const TOP = 22;
const BOTTOM = 24; // x-axis band (day letters) inside the SVG so it's never clipped
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function plural(n: number) {
  return `${n} piece${n === 1 ? '' : 's'}`;
}

/** 14-day columns with a dashed daily-limit line; coral columns are over the limit. */
export function Chart14({ series, limit, today }: { series: DayCount[]; limit: number; today: string }) {
  const [active, setActive] = useState<number | null>(null);
  const n = series.length;
  const slot = W / n;
  const barW = Math.min(16, slot - 6);
  const max = Math.max(limit, ...series.map((d) => d.count), 1);
  const yMax = Math.ceil(max * 1.15);
  const plotH = H - TOP - BOTTOM;
  const y = (v: number) => TOP + plotH * (1 - v / yMax);
  const base = y(0);
  const limitY = y(limit);
  const peak = series.reduce((best, d, i) => (d.count > series[best].count ? i : best), 0);
  const labelled = new Set([n - 1, peak]); // today + the busiest day; the rest via hover/table

  const total = series.reduce((a, d) => a + d.count, 0);
  const overDays = series.filter((d) => d.count > limit).length;
  const summary = `Last 14 days: ${plural(total)} in total, over your limit of ${limit} on ${overDays} day${overDays === 1 ? '' : 's'}.`;

  return (
    <section className="card" aria-labelledby="chart-h">
      <div className="row-between">
        <h2 id="chart-h" className="card-title">
          Pieces per day, last 14 days
        </h2>
        <span className="legend">
          <svg width="22" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="22" y2="4" className="limit-line" />
          </svg>
          limit {limit}
        </span>
      </div>
      <div className="chart-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={summary}>
          <line x1={0} x2={W} y1={base} y2={base} className="axis-line" />
          {series.map((d, i) => {
            const x = i * slot + (slot - barW) / 2;
            const top = y(d.count);
            const h = base - top;
            const r = Math.min(4, h);
            const over = d.count > limit;
            const isToday = d.date === today;
            // 4px rounded data-end, square at the baseline.
            const path =
              h <= 0
                ? ''
                : `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${base} Z`;
            return (
              <g
                key={d.date}
                className={`bar-g ${active === i ? 'is-active' : ''}`}
                tabIndex={0}
                aria-label={`${formatDayShort(d.date)}: ${plural(d.count)}${over ? ', over your limit' : ''}`}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive((a) => (a === i ? null : a))}
                onFocus={() => setActive(i)}
                onBlur={() => setActive((a) => (a === i ? null : a))}
              >
                <rect x={i * slot} y={TOP - 18} width={slot} height={base - TOP + 18} fill="transparent" />
                {path && <path d={path} className={`bar ${over ? 'bar-over' : ''} ${isToday ? 'bar-today' : ''}`} />}
                {labelled.has(i) && d.count > 0 && (
                  <text x={x + barW / 2} y={top - 5} textAnchor="middle" className="bar-label">
                    {d.count}
                  </text>
                )}
                <text x={x + barW / 2} y={H - 7} textAnchor="middle" className={`day-label ${isToday ? 'is-today' : ''}`}>
                  {DAY_LETTERS[weekdayOf(d.date)]}
                </text>
              </g>
            );
          })}
          <line x1={0} x2={W} y1={limitY} y2={limitY} className="limit-line" />
        </svg>
        {active !== null && (
          <div
            className="chart-tip"
            style={{ left: `${((active + 0.5) / n) * 100}%`, top: `${(y(series[active].count) / H) * 100}%` }}
            aria-hidden="true"
          >
            <strong>{plural(series[active].count)}</strong>
            <span>{series[active].date === today ? 'Today' : formatDayShort(series[active].date)}</span>
          </div>
        )}
      </div>
      <details className="table-view">
        <summary>Show as table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Pieces</th>
            </tr>
          </thead>
          <tbody>
            {[...series].reverse().map((d) => (
              <tr key={d.date}>
                <td>{d.date === today ? 'Today' : formatDayShort(d.date)}</td>
                <td>
                  {d.count}
                  {d.count > limit ? ' (over)' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
