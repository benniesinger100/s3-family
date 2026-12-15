import { formatDuration, percentChange, type DayGaps, type Summary } from '@gum/stats';
import { countText, type FlavorLooks } from '../lib/flavors';

function fmtAvg(v: number | null) {
  return v === null ? '–' : v.toFixed(1).replace(/\.0$/, '');
}

/** Today's pieces by flavour: a count per flavour (badge + name) and a split bar. */
function FlavorSplit({ summary, looks }: { summary: Summary; looks: FlavorLooks }) {
  const counts = summary.today_by_flavor;
  const total = counts.reduce((a, c) => a + c.count, 0);
  const words = counts.map((c) => countText(c.count, c.flavor)).join(', ');
  return (
    <div className="figure figure-wide">
      <dt>Today by flavour</dt>
      <dd className="split-items">
        {counts.map((c) => {
          const look = looks(c.flavor);
          return (
            <span key={c.flavor ?? ''} className="split-item">
              <span className={`flavor-badge ${look.cls}`} aria-hidden="true">
                {look.badge}
              </span>
              <span className="split-num">{c.count}</span>
              {look.label}
            </span>
          );
        })}
      </dd>
      <dd>
        <div className={`split-bar ${total ? '' : 'is-empty'}`} role="img" aria-label={total ? `Today: ${words}` : 'No pieces today yet'}>
          {counts
            .filter((c) => c.count > 0)
            .map((c) => (
              <span key={c.flavor ?? ''} className={`split-seg ${looks(c.flavor).cls}`} style={{ flexGrow: c.count }} />
            ))}
        </div>
      </dd>
    </div>
  );
}

export function Figures({ summary, gaps, looks }: { summary: Summary; gaps: DayGaps; looks: FlavorLooks }) {
  const change = percentChange(summary.avg_7d, summary.avg_prev_7d);
  const changeText = change === null ? '–' : `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(Math.round(change))}%`;
  const tone = change === null || Math.round(change) === 0 ? '' : change < 0 ? 'good' : 'bad';
  const shortest = summary.shortest_gap_today_ms;
  const shortestIsShort = shortest !== null && shortest < summary.quick_repeat_minutes * 60_000;
  return (
    <section className="card" aria-labelledby="fig-h">
      <h2 id="fig-h" className="card-title">
        Trends
      </h2>
      <dl className="figures">
        <FlavorSplit summary={summary} looks={looks} />
        <div className="figure">
          <dt>7-day average</dt>
          <dd className="figure-value">
            {fmtAvg(summary.avg_7d)}
            {summary.avg_7d !== null && <small> /day</small>}
          </dd>
          <dd className="figure-sub">last 7 full days</dd>
        </div>
        <div className="figure">
          <dt>vs prior 7 days</dt>
          <dd className={`figure-value ${tone}`}>{changeText}</dd>
          <dd className="figure-sub">{summary.avg_prev_7d === null ? 'not enough history' : `was ${fmtAvg(summary.avg_prev_7d)}/day`}</dd>
        </div>
        <div className="figure">
          <dt>Avg gap today</dt>
          <dd className="figure-value">{gaps.avg_gap_ms === null ? '–' : formatDuration(gaps.avg_gap_ms)}</dd>
          <dd className="figure-sub">{gaps.count < 2 ? 'needs 2 pieces' : 'between pieces'}</dd>
        </div>
        <div className="figure">
          <dt>Short gaps today</dt>
          <dd className={`figure-value ${summary.short_gaps_today > 0 ? 'quick' : ''}`}>{summary.short_gaps_today}</dd>
          <dd className="figure-sub">under {summary.quick_repeat_minutes} min apart</dd>
        </div>
        <div className="figure">
          <dt>Shortest gap today</dt>
          <dd className={`figure-value ${shortestIsShort ? 'quick' : ''}`}>{shortest === null ? '–' : formatDuration(shortest)}</dd>
          <dd className="figure-sub">{shortest === null ? 'needs 2 tapped pieces' : 'tapped pieces only'}</dd>
        </div>
        <div className="figure">
          <dt>Longest gap today</dt>
          <dd className="figure-value">{gaps.longest_gap_ms === null ? '–' : formatDuration(gaps.longest_gap_ms)}</dd>
          <dd className="figure-sub">{gaps.count < 2 ? 'needs 2 pieces' : `across ${gaps.count} pieces`}</dd>
        </div>
      </dl>
    </section>
  );
}
