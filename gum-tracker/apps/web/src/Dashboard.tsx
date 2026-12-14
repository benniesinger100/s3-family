import { useCallback, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { computeSummary, dailySeries, dateKey, formatDayLabel, gapsForDay, hourHistogram, shortGaps } from '@gum/stats';
import { useGum } from './lib/useGum';
import { useNow } from './lib/useNow';
import { errorMessage } from './lib/time';
import type { Piece } from './lib/types';
import { AddPast } from './components/AddPast';
import { Chart14 } from './components/Chart14';
import { DataTools } from './components/DataTools';
import { EditPieceModal } from './components/EditPieceModal';
import { Figures } from './components/Figures';
import { Hero } from './components/Hero';
import { History } from './components/History';
import { HourStrip } from './components/HourStrip';
import { CloudOffIcon, GumMark } from './components/Icons';
import { Setup } from './components/Setup';
import { TodayCard } from './components/TodayCard';
import { Toast, useToast } from './components/Toast';

export function Dashboard({ session }: { session: Session }) {
  const { toast, show, dismiss } = useToast();
  const notifyError = useCallback((m: string) => show(m, { tone: 'error' }), [show]);
  const gum = useGum(session, notifyError);
  const { actions } = gum;
  const now = useNow(30_000);
  const todayKey = dateKey(now);
  const [editing, setEditing] = useState<{ piece: Piece; focusNote: boolean } | null>(null);

  const piecesRef = useRef(gum.pieces);
  piecesRef.current = gum.pieces;

  const summary = useMemo(
    () =>
      computeSummary({
        pieces: gum.pieces,
        now,
        dailyLimit: gum.limit,
        quickRepeatMinutes: gum.quickRepeat,
        firstChewedAt: gum.firstMs,
        lastChewedAt: gum.lastMs,
      }),
    [gum.pieces, now, gum.limit, gum.quickRepeat, gum.firstMs, gum.lastMs],
  );
  // Short gaps over every loaded piece, recomputed from timestamps on every change.
  const quickGaps = useMemo(() => shortGaps(gum.pieces, gum.quickRepeat), [gum.pieces, gum.quickRepeat]);
  const quickNextById = useMemo(() => new Map([...quickGaps.next].map(([p, g]) => [p.id, g])), [quickGaps]);
  const gaps = useMemo(() => gapsForDay(gum.pieces, todayKey), [gum.pieces, todayKey]);
  const series = useMemo(() => dailySeries(gum.pieces, todayKey, 14), [gum.pieces, todayKey]);
  const hist = useMemo(() => hourHistogram(gum.pieces, now, 30), [gum.pieces, now]);

  const undo = useCallback(
    async (ids: string[]) => {
      try {
        await actions.deletePieces(ids);
        show(ids.length === 1 ? 'Removed.' : `Removed ${ids.length} pieces.`);
      } catch (e) {
        notifyError(errorMessage(e));
      }
    },
    [actions, show, notifyError],
  );

  const openEdit = useCallback((id: string, focusNote: boolean) => {
    const piece = piecesRef.current.find((p) => p.id === id);
    if (piece) setEditing({ piece, focusNote });
  }, []);

  async function logNow() {
    const [id] = await actions.logPieces([Date.now()], null, 'tap');
    const count = summary.today_count + 1;
    const over = count - summary.daily_limit;
    show(`Logged · ${count} today${over > 0 ? ` (${over} over)` : ''}`, {
      actions: [
        { label: 'Add note', onClick: () => openEdit(id, true) },
        { label: 'Undo', onClick: () => void undo([id]) },
      ],
    });
  }

  async function addPast(times: number[], note: string | null, chewedAtMs: number) {
    const ids = await actions.logPieces(times, note, 'backfill');
    const day = formatDayLabel(dateKey(chewedAtMs), todayKey);
    show(`Added ${ids.length} piece${ids.length === 1 ? '' : 's'} · ${day}`, { actions: [{ label: 'Undo', onClick: () => void undo(ids) }] });
  }

  const statusPill = !gum.online ? (
    <span className="pill pill-alert">
      <CloudOffIcon width={16} height={16} /> Offline{gum.queuedCount ? ` · ${gum.queuedCount} waiting` : ''}
    </span>
  ) : gum.queuedCount ? (
    <span className="pill pill-soft">Syncing {gum.queuedCount}…</span>
  ) : gum.realtime === 'live' ? (
    <span className="pill pill-brand">
      <span className="live-dot" aria-hidden="true" /> Live
    </span>
  ) : null;

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <GumMark size={30} />
          <span>Gum Tracker</span>
        </div>
        <div role="status">{statusPill}</div>
      </header>
      {gum.loadError && (
        <div className="banner" role="alert">
          <span>Couldn't load your data: {gum.loadError}</span>
          <button type="button" className="btn btn-ghost" onClick={() => void actions.refresh()}>
            Retry
          </button>
        </div>
      )}
      <main className={`layout ${gum.status === 'loading' ? 'is-loading' : ''}`}>
        <div className="col">
          <Hero
            lastMs={summary.last_chewed_at ? Date.parse(summary.last_chewed_at) : null}
            over={summary.over_limit}
            loading={gum.status === 'loading'}
            quickUntil={summary.quick_repeat_until ? Date.parse(summary.quick_repeat_until) : null}
            quickMinutes={summary.quick_repeat_minutes}
            onLog={() => void logNow()}
          />
          <TodayCard summary={summary} loading={gum.status === 'loading'} onLimit={actions.setLimit} onQuickRepeat={actions.setQuickRepeat} />
          <Figures summary={summary} gaps={gaps} />
          <Chart14 series={series} shortGaps={summary.short_gaps_14d} quickMinutes={summary.quick_repeat_minutes} limit={summary.daily_limit} today={todayKey} />
          <HourStrip hist={hist} />
        </div>
        <div className="col">
          <History
            pieces={gum.pieces}
            todayKey={todayKey}
            limit={summary.daily_limit}
            gaps={quickGaps}
            online={gum.online}
            onEdit={(p) => setEditing({ piece: p, focusNote: false })}
            onLoadOlder={actions.loadOlder}
          />
          <AddPast onAdd={addPast} />
          <DataTools
            online={gum.online}
            fetchAll={actions.fetchAll}
            importRows={actions.importRows}
            notify={(m, tone) => show(m, { tone })}
          />
          <Setup session={session} />
        </div>
      </main>
      <EditPieceModal
        piece={editing?.piece ?? null}
        focusNote={editing?.focusNote}
        quickNext={editing ? quickNextById.get(editing.piece.id) ?? null : null}
        quickMinutes={summary.quick_repeat_minutes}
        onClose={() => setEditing(null)}
        onSave={async (id, patch) => {
          await actions.updatePiece(id, patch);
          show('Saved.');
        }}
        onDelete={async (id) => {
          await actions.deletePieces([id]);
          show('Piece deleted.');
        }}
      />
      <Toast toast={toast} onDismiss={dismiss} />
    </>
  );
}
