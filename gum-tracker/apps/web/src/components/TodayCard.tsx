import { LIMIT_MAX, LIMIT_MIN, QUICK_REPEAT_MAX, QUICK_REPEAT_MIN, type Summary } from '@gum/stats';
import { MinusIcon, PlusIcon } from './Icons';

interface Props {
  summary: Summary;
  loading: boolean;
  onLimit: (n: number) => void;
  onQuickRepeat: (n: number) => void;
}

/** The short-gap time moves in 5-minute steps (5, 10 … 240). */
const QUICK_STEP = 5;

export function TodayCard({ summary, loading, onLimit, onQuickRepeat }: Props) {
  const quick = summary.quick_repeat_minutes;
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
      <div className="row-between limit-row">
        <span className="muted" id="quick-label">
          Short gap under
        </span>
        <div className="stepper" role="group" aria-labelledby="quick-label">
          <button
            type="button"
            className="icon-btn"
            aria-label="Shorten the short-gap time by 5 minutes"
            disabled={quick <= QUICK_REPEAT_MIN}
            onClick={() => onQuickRepeat(Math.ceil(quick / QUICK_STEP) * QUICK_STEP - QUICK_STEP)}
          >
            <MinusIcon />
          </button>
          <output className="stepper-value stepper-value-wide" aria-live="polite">
            {quick}
            <small> min</small>
          </output>
          <button
            type="button"
            className="icon-btn"
            aria-label="Lengthen the short-gap time by 5 minutes"
            disabled={quick >= QUICK_REPEAT_MAX}
            onClick={() => onQuickRepeat(Math.floor(quick / QUICK_STEP) * QUICK_STEP + QUICK_STEP)}
          >
            <PlusIcon />
          </button>
        </div>
      </div>
    </section>
  );
}
