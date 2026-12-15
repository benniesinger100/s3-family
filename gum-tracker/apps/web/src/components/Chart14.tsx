import { useState } from 'react';
import { formatDayShort, shortGapsPhrase, weekdayOf, type DayCount, type FlavorCount, type FlavorDay } from '@gum/stats';
import { countText, type FlavorLooks } from '../lib/flavors';

const W = 340;
const H = 184;
const TOP = 22;
const BOTTOM = 40; // x-axis band (day letters, then short-gap counts) inside the SVG so it's never clipped
const GAP = 2; // surface gap between stacked segments
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function plural(n: number) {
  return `${n} piece${n === 1 ? '' : 's'}`;
}

interface Props {
  /** One entry per day, oldest first, with the count per flavour (same flavours every day). */
  series: FlavorDay[];
  looks: FlavorLooks;
  /** Short gaps per day, same days as `series`. */
  shortGaps: DayCount[];
  quickMinutes: number;
  limit: number;
  today: string;
}

/** "4 Peppermint, 2 Wintermint" (flavours with pieces only). */
function splitWords(counts: readonly FlavorCount[]): string {
  return counts
    .filter((c) => c.count > 0)
    .map((c) => countText(c.count, c.flavor))
    .join(', ');
}

/**
 * 14-day columns stacked by flavour (the list order from the baseline up, "No flavour" on
 * top), with a dashed daily-limit line. Counts above today and the busiest day turn coral
 * when over the limit. Under each day letter, a small red number counts that day's short
 * gaps (blank for none).
 */
export function Chart14({ series, looks, shortGaps, quickMinutes, limit, today }: Props) {
  const gapsOn = (date: string) => shortGaps.find((g) => g.date === date)?.count ?? 0;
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

  const keys = series[0]?.by_flavor.map((c) => c.flavor) ?? [];
  const totals = keys.map((flavor) => ({
    flavor,
    count: series.reduce((a, d) => a + (d.by_flavor.find((c) => c.flavor === flavor)?.count ?? 0), 0),
  }));
  // The legend: every listed flavour, plus "No flavour" or others only when they have pieces.
  const legend = keys.filter((k, i) => totals[i].count > 0 || (k !== null && looks(k).cls !== 'flv-other'));

  const total = series.reduce((a, d) => a + d.count, 0);
  const overDays = series.filter((d) => d.count > limit).length;
  const totalGaps = shortGaps.reduce((a, d) => a + d.count, 0);
  const totalSplit = splitWords(totals);
  const summary = `Last 14 days: ${plural(total)} in total${totalSplit ? ` (${totalSplit})` : ''}, over your limit of ${limit} on ${overDays} day${overDays === 1 ? '' : 's'}, ${shortGapsPhrase(totalGaps)}.`;

  return (
    <section className="card" aria-labelledby="chart-h">
      <div className="row-between">
        <h2 id="chart-h" className="card-title">
          Pieces per day, last 14 days
        </h2>
        <span className="legend-limit">
          <svg width="22" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="22" y2="4" className="limit-line" />
          </svg>
          limit {limit}
        </span>
      </div>
      <div className="chart-legend">
        <ul aria-label="Flavours">
          {legend.map((k) => {
            const look = looks(k);
            return (
              <li key={k ?? ''}>
                <span className={`flv-swatch ${look.cls}`} aria-hidden="true" />
                {look.label}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="chart-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={summary}>
          <line x1={0} x2={W} y1={base} y2={base} className="axis-line" />
          {series.map((d, i) => {
            const x = i * slot + (slot - barW) / 2;
            const top = y(d.count);
            const over = d.count > limit;
            const isToday = d.date === today;
            const parts = d.by_flavor.filter((c) => c.count > 0);
            const words = splitWords(d.by_flavor);
            let below = 0;
            return (
              <g
                key={d.date}
                className={`bar-g ${active === i ? 'is-active' : ''}`}
                tabIndex={0}
                aria-label={`${formatDayShort(d.date)}: ${plural(d.count)}${words ? ` (${words})` : ''}${over ? ', over your limit' : ''}, ${shortGapsPhrase(gapsOn(d.date))}`}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive((a) => (a === i ? null : a))}
                onFocus={() => setActive(i)}
                onBlur={() => setActive((a) => (a === i ? null : a))}
              >
                <rect x={i * slot} y={TOP - 18} width={slot} height={base - TOP + 18} fill="transparent" />
                {parts.map((c, j) => {
                  const first = j === 0;
                  const last = j === parts.length - 1;
                  // A 2px surface gap between segments: each side gives up 1px.
                  const bottom = y(below) - (first ? 0 : GAP / 2);
                  below += c.count;
                  const segTop = y(below) + (last ? 0 : GAP / 2);
                  const h = Math.max(bottom - segTop, 1);
                  const t = bottom - h;
                  // The top segment gets the 4px rounded data-end; the rest are square.
                  const r = last ? Math.min(4, h, barW / 2) : 0;
                  const path = r
                    ? `M${x},${bottom} V${t + r} Q${x},${t} ${x + r},${t} H${x + barW - r} Q${x + barW},${t} ${x + barW},${t + r} V${bottom} Z`
                    : `M${x},${bottom} V${t} H${x + barW} V${bottom} Z`;
                  return <path key={c.flavor ?? ''} d={path} className={`bar-seg ${looks(c.flavor).cls}`} data-flavor={c.flavor ?? ''} />;
                })}
                {labelled.has(i) && d.count > 0 && (
                  <text x={x + barW / 2} y={top - 5} textAnchor="middle" className={`bar-label ${over ? 'is-over' : ''}`}>
                    {d.count}
                  </text>
                )}
                <text x={x + barW / 2} y={H - 23} textAnchor="middle" className={`day-label ${isToday ? 'is-today' : ''}`}>
                  {DAY_LETTERS[weekdayOf(d.date)]}
                </text>
                {gapsOn(d.date) > 0 && (
                  <text x={x + barW / 2} y={H - 6} textAnchor="middle" className="short-gap-label">
                    {gapsOn(d.date)}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={0} x2={W} y1={limitY} y2={limitY} className="limit-line" />
        </svg>
        {active !== null && (
          <div
            className="chart-tip"
            style={{
              left: `${((active + 0.5) / n) * 100}%`,
              top: `${(y(series[active].count) / H) * 100}%`,
              // Keep the tip inside the card: lean it inwards near either edge.
              transform: `translate(${active < n / 3 ? '-16px' : active >= (2 * n) / 3 ? 'calc(-100% + 16px)' : '-50%'}, calc(-100% - 10px))`,
            }}
            aria-hidden="true"
          >
            <strong>
              {plural(series[active].count)}
              {series[active].count > limit ? ' · over' : ''}
            </strong>
            {series[active].count > 0 && (
              <span className="tip-flavors">
                {series[active].by_flavor
                  .filter((c) => c.count > 0)
                  .map((c) => (
                    <span key={c.flavor ?? ''}>
                      <span className={`flv-swatch ${looks(c.flavor).cls}`} />
                      {countText(c.count, c.flavor)}
                    </span>
                  ))}
              </span>
            )}
            {gapsOn(series[active].date) > 0 && <span className="tip-quick">{shortGapsPhrase(gapsOn(series[active].date))}</span>}
            <span>{series[active].date === today ? 'Today' : formatDayShort(series[active].date)}</span>
          </div>
        )}
      </div>
      <p className="chart-caption muted">
        <strong>Red numbers</strong> under the days count short gaps: a piece started under {quickMinutes} min after the one before.
      </p>
      <details className="table-view">
        <summary>Show as table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Pieces</th>
              <th scope="col">Flavours</th>
              <th scope="col">Short gaps</th>
            </tr>
          </thead>
          <tbody>
            {[...series].reverse().map((d) => {
              const parts = d.by_flavor.filter((c) => c.count > 0);
              return (
                <tr key={d.date}>
                  <td>{d.date === today ? 'Today' : formatDayShort(d.date)}</td>
                  <td>
                    {d.count}
                    {d.count > limit ? ' (over)' : ''}
                  </td>
                  <td className="cell-flavors">
                    {parts.length === 0
                      ? '–'
                      : parts.map((c, j) => (
                          <span key={c.flavor ?? ''}>
                            {j > 0 && <br />}
                            {countText(c.count, c.flavor)}
                          </span>
                        ))}
                  </td>
                  <td>{gapsOn(d.date)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
    </section>
  );
}
