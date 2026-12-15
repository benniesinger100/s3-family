import { useMemo, useState } from 'react';
import {
  countByFlavor,
  flavorKeys,
  formatClock,
  formatDayLabel,
  formatDuration,
  formatGap,
  groupByDay,
  shortGapsPhrase,
  type ShortGapAnalysis,
} from '@gum/stats';
import { countText, type FlavorLooks } from '../lib/flavors';
import type { Piece } from '../lib/types';
import { ChevronIcon } from './Icons';

interface Props {
  pieces: Piece[];
  todayKey: string;
  limit: number;
  /** Short gaps over the loaded pieces (flags each piece that is followed too soon). */
  gaps: ShortGapAnalysis<Piece>;
  flavors: string[];
  looks: FlavorLooks;
  onEdit: (p: Piece) => void;
  onLoadOlder: () => Promise<void>;
  online: boolean;
}

const INITIAL_DAYS = 3;

/** " · " between phrases in a day header (no-break spaces, so it keeps its width). */
function Sep() {
  return <span className="day-sep">{'\u00a0·\u00a0'}</span>;
}

export function History({ pieces, todayKey, limit, gaps, flavors, looks, onEdit, onLoadOlder, online }: Props) {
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
        // "4 Peppermint · 2 Wintermint"; nothing on days where no piece has a flavour.
        const split = g.items.some((p) => p.flavor)
          ? countByFlavor(g.items, flavors, flavorKeys(g.items, flavors)).filter((c) => c.count > 0)
          : [];
        return (
          <div key={g.date} className="day-group">
            <h3 className="day-head">
              <span className="day-title">{formatDayLabel(g.date, todayKey)}</span>
              {/* Phrases wrap whole; the separator that would start a line is clipped. */}
              <span className="day-count">
                <span className="day-parts">
                  <span className={`day-part ${over ? 'is-over' : ''}`}>
                    {g.items.length} piece{g.items.length === 1 ? '' : 's'}
                  </span>
                  {over && (
                    <span className="day-part is-over">
                      <Sep />
                      over limit
                    </span>
                  )}
                  {split.map((c) => (
                    <span key={c.flavor ?? ''} className="day-part">
                      <Sep />
                      <span className={`flv-dot ${looks(c.flavor).cls}`} aria-hidden="true" />
                      {countText(c.count, c.flavor)}
                    </span>
                  ))}
                  {quick > 0 && (
                    <span className="day-part is-quick">
                      <Sep />
                      {shortGapsPhrase(quick)}
                    </span>
                  )}
                </span>
              </span>
            </h3>
            <ul className="piece-list">
              {g.items.map((p) => {
                const next = gaps.next.get(p);
                const flag = next ? `, short gap: next piece ${formatDuration(next.ms)} later` : '';
                const look = looks(p.flavor);
                return (
                <li key={p.id}>
                  <button
                    type="button"
                    className={`piece-row ${next ? 'is-quick' : ''}`}
                    onClick={() => onEdit(p)}
                    aria-label={`${formatClock(p.chewed_at)}, ${look.label}${p.note ? `, ${p.note}` : ''}${flag}. Edit`}
                  >
                    <span className={`flavor-badge ${look.cls}`} title={look.label} aria-hidden="true">
                      {look.badge}
                    </span>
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
