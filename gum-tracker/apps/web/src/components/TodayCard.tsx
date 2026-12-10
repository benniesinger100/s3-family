import { LIMIT_MAX, LIMIT_MIN, type Summary } from '@gum/stats';
import { MinusIcon, PlusIcon } from './Icons';

interface Props {
  summary: Summary;
  loading: boolean;
  onLimit: (n: number) => void;
}

export function TodayCard({ summary, loading, onLimit }: Props) {
  const { today_count: count, daily_limit: limit, remaining, over_limit: over } = summary;
  const pct = Math.min(100, (count / limit) * 100);
  const status = over ? `${count - limit} over your limit` : remaining === 0 ? 'At your limit' : `${remaining} left`;
  return (
    <section className={`card today ${over ? 'is-over' : ''}`} aria-labelledby="today-h">
      <div className="row-between">
        <h2 id="today-h" className="card-title">
          Today
        </h2>
        {!loading && <span className={`pill ${over ? 'pill-alert' : 'pill-brand'}`}>{status}</span>}
      </div>
      <div className="today-count">
        <span className="today-num">{loading ? '–' : count}</span>
        <span className="today-of">/ {limit}</span>
      </div>
      <div
        className="meter"
        role="meter"
        aria-label="Pieces today versus your daily limit"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={count}
        aria-valuetext={`${count} of ${limit}`}
      >
        <div className="meter-fill" style={{ width: `${loading ? 0 : pct}%` }} />
      </div>
      <div className="row-between limit-row">
        <span className="muted">Daily limit</span>
        <div className="stepper" role="group" aria-label="Daily limit">
          <button type="button" className="icon-btn" aria-label="Lower daily limit" disabled={limit <= LIMIT_MIN} onClick={() => onLimit(limit - 1)}>
            <MinusIcon />
          </button>
          <output className="stepper-value" aria-live="polite">
            {limit}
          </output>
          <button type="button" className="icon-btn" aria-label="Raise daily limit" disabled={limit >= LIMIT_MAX} onClick={() => onLimit(limit + 1)}>
            <PlusIcon />
          </button>
        </div>
      </div>
    </section>
  );
}
