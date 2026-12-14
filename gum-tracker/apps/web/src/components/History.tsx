import { useMemo, useState } from 'react';
import { formatClock, formatDayLabel, formatDuration, formatGap, groupByDay, shortGapsPhrase, type ShortGapAnalysis } from '@gum/stats';
import type { Piece } from '../lib/types';
import { ChevronIcon } from './Icons';

interface Props {
  pieces: Piece[];
  todayKey: string;
  limit: number;
  /** Short gaps over the loaded pieces (flags each piece that is followed too soon). */
  gaps: ShortGapAnalysis<Piece>;
  onEdit: (p: Piece) => void;
  onLoadOlder: () => Promise<void>;
  online: boolean;
}

const INITIAL_DAYS = 3;

export function History({ pieces, todayKey, limit, gaps, onEdit, onLoadOlder, online }: Props) {
  const groups = useMemo(() => groupByDay(pieces), [pieces]);
  const [shown, setShown] = useState(INITIAL_DAYS);
  const [loading, setLoading] = useState(false);
  const visible = groups.slice(0, shown);

  return (
    <section className="card" aria-labelledby="hist-h">
      <h2 id="hist-h" className="card-title">
        History
      </h2>
      {groups.length === 0 && <p className="muted">No pieces yet. Your history shows up here, grouped by day.</p>}
      {visible.map((g) => {
        const over = g.items.length > limit;
        const quick = gaps.byDay.get(g.date) ?? 0;
        return (
          <div key={g.date} className="day-group">
            <h3 className="day-head">
              <span>{formatDayLabel(g.date, todayKey)}</span>
              <span className={`day-count ${over ? 'is-over' : ''}`}>
                {g.items.length} piece{g.items.length === 1 ? '' : 's'}
                {over && ' · over limit'}
                {quick > 0 && <span className="is-quick"> · {shortGapsPhrase(quick)}</span>}
              </span>
            </h3>
            <ul className="piece-list">
              {g.items.map((p) => {
                const next = gaps.next.get(p);
                const flag = next ? `, short gap: next piece ${formatDuration(next.ms)} later` : '';
                return (
                <li key={p.id}>
                  <button
                    type="button"
                    className={`piece-row ${next ? 'is-quick' : ''}`}
                    onClick={() => onEdit(p)}
                    aria-label={`${formatClock(p.chewed_at)}${p.note ? `, ${p.note}` : ''}${flag}. Edit`}
                  >
                    <span className="piece-time">{formatClock(p.chewed_at)}</span>
                    <span className={`piece-note ${p.note ? '' : 'is-empty'}`}>{p.note ?? 'Add a note'}</span>
                    {p.pending && <span className="pill pill-soft">waiting to sync</span>}
                    {next && (
                      <span className="quick-flag" aria-hidden="true">
                        <span className="quick-dot" />
                        next {formatGap(next.ms)}
                      </span>
                    )}
                    <ChevronIcon className="piece-chevron" width={18} height={18} />
                  </button>
                </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      <div className="history-more">
        {shown < groups.length ? (
          <button type="button" className="btn btn-secondary" onClick={() => setShown((s) => s + 7)}>
            Show more days
          </button>
        ) : (
          groups.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={loading || !online}
              onClick={async () => {
                setLoading(true);
                try {
                  await onLoadOlder();
                  setShown((s) => s + 7);
                } finally {
                  setLoading(false);
                }
              }}
            >
              {loading ? 'Loading…' : 'Load older history'}
            </button>
          )
        )}
      </div>
    </section>
  );
}
