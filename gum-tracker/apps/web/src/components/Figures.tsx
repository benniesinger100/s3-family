import { formatDuration, percentChange, type DayGaps, type Summary } from '@gum/stats';

function fmtAvg(v: number | null) {
  return v === null ? '–' : v.toFixed(1).replace(/\.0$/, '');
}

export function Figures({ summary, gaps }: { summary: Summary; gaps: DayGaps }) {
  const change = percentChange(summary.avg_7d, summary.avg_prev_7d);
  const changeText = change === null ? '–' : `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(Math.round(change))}%`;
  const tone = change === null || Math.round(change) === 0 ? '' : change < 0 ? 'good' : 'bad';
  return (
    <section className="card" aria-labelledby="fig-h">
      <h2 id="fig-h" className="card-title">
        Trends
      </h2>
      <dl className="figures">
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
          <dt>Longest gap today</dt>
          <dd className="figure-value">{gaps.longest_gap_ms === null ? '–' : formatDuration(gaps.longest_gap_ms)}</dd>
          <dd className="figure-sub">{gaps.count < 2 ? 'needs 2 pieces' : `across ${gaps.count} pieces`}</dd>
        </div>
      </dl>
    </section>
  );
}
