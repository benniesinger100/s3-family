import { useState } from 'react';
import { busiestHour, busiestHourSentence, hourLabel } from '@gum/stats';

const TICKS = [0, 6, 12, 18];

/** 24 cells, one per hour of the day; stronger blue = more pieces (last 30 days). */
export function HourStrip({ hist }: { hist: number[] }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(...hist, 0);
  const best = busiestHour(hist);
  const sentence = busiestHourSentence(hist);
  return (
    <section className="card" aria-labelledby="hours-h">
      <h2 id="hours-h" className="card-title">
        Time of day, last 30 days
      </h2>
      <div className="hours-wrap">
        <div className="hours" role="img" aria-label={sentence}>
          {hist.map((c, h) => {
            // Sequential single-hue ramp: 0 → surface tint, max → full brand blue.
            const strength = max ? 14 + Math.round((c / max) * 86) : 0;
            return (
              <div
                key={h}
                className={`hour ${c === 0 ? 'is-zero' : ''} ${active === h ? 'is-active' : ''}`}
                style={c ? { background: `color-mix(in srgb, var(--brand) ${strength}%, var(--surface-2))` } : undefined}
                tabIndex={0}
                aria-label={`${hourLabel(h)}: ${c} piece${c === 1 ? '' : 's'}`}
                onPointerEnter={() => setActive(h)}
                onPointerLeave={() => setActive((a) => (a === h ? null : a))}
                onFocus={() => setActive(h)}
                onBlur={() => setActive((a) => (a === h ? null : a))}
              >
                {best && best.hour === h && <span className="hour-peak" aria-hidden="true" />}
              </div>
            );
          })}
        </div>
        {active !== null && (
          <div className="chart-tip hour-tip" style={{ left: `${((active + 0.5) / 24) * 100}%` }} aria-hidden="true">
            <strong>
              {hist[active]} piece{hist[active] === 1 ? '' : 's'}
            </strong>
            <span>
              {hourLabel(active)}–{hourLabel(active + 1)}
            </span>
          </div>
        )}
        <div className="hours-axis" aria-hidden="true">
          {TICKS.map((h) => (
            <span key={h} style={{ left: `${(h / 24) * 100}%` }}>
              {hourLabel(h).replace(' ', '').toLowerCase()}
            </span>
          ))}
        </div>
      </div>
      <p className="hours-sentence">{sentence}</p>
    </section>
  );
}
