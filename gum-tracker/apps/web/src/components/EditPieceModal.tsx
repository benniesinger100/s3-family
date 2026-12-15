import { useEffect, useState, type FormEvent } from 'react';
import { MAX_FUTURE_MS, NOTE_MAX, formatClock, formatDuration, normaliseNote, type Gap } from '@gum/stats';
import type { FlavorLooks } from '../lib/flavors';
import { fromLocalInput, toLocalInput, errorMessage } from '../lib/time';
import type { Piece } from '../lib/types';
import { FlavorPicker } from './FlavorPicker';
import { Modal } from './Modal';

interface Props {
  piece: Piece | null;
  focusNote?: boolean;
  /** The short gap that follows this piece, if any. */
  quickNext?: Gap<Piece> | null;
  quickMinutes: number;
  flavors: string[];
  looks: FlavorLooks;
  onClose: () => void;
  onSave: (id: string, patch: { chewed_at: string; note: string | null; flavor: string | null }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function EditPieceModal({ piece, focusNote, quickNext, quickMinutes, flavors, looks, onClose, onSave, onDelete }: Props) {
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
  const [flavor, setFlavor] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!piece) return;
    setWhen(toLocalInput(Date.parse(piece.chewed_at)));
    setNote(piece.note ?? '');
    setFlavor(piece.flavor ?? null);
    setConfirming(false);
    setError(null);
  }, [piece]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!piece) return;
    const ms = fromLocalInput(when);
    if (!Number.isFinite(ms)) return setError('Pick a date and time.');
    if (ms > Date.now() + MAX_FUTURE_MS) return setError("That time is in the future.");
    setBusy(true);
    setError(null);
    try {
      // Keep the original seconds if the minute didn't change.
      const sameMinute = toLocalInput(Date.parse(piece.chewed_at)) === when;
      await onSave(piece.id, { chewed_at: sameMinute ? piece.chewed_at : new Date(ms).toISOString(), note: normaliseNote(note), flavor });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!piece) return;
    setBusy(true);
    setError(null);
    try {
      await onDelete(piece.id);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  const count = [...note].length;
  // The list, the piece's own flavour if it has since left the list, and "No flavour".
  const options: (string | null)[] = [...flavors];
  if (piece?.flavor && !flavors.includes(piece.flavor)) options.push(piece.flavor);
  options.push(null);
  return (
    <Modal open={piece !== null} title={confirming ? 'Delete this piece?' : 'Edit piece'} onClose={onClose}>
      {confirming ? (
        <div className="stack">
          <p className="muted">It will be removed from your history and stats. This can't be undone.</p>
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setConfirming(false)} disabled={busy}>
              Keep it
            </button>
            <button type="button" className="btn btn-danger" onClick={remove} disabled={busy}>
              {busy ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </div>
      ) : (
        <form className="stack" onSubmit={save}>
          {quickNext && (
            <p className="quick-note" role="note">
              <span className="quick-dot" aria-hidden="true" />
              <span>
                Short gap: the next piece ({formatClock(quickNext.to.chewed_at)}) started {formatDuration(quickNext.ms)} after this one, under
                your {quickMinutes}-min mark.
              </span>
            </p>
          )}
          {piece && piece.source && piece.source !== 'tap' && (
            <p className="source-note muted">
              {piece.source === 'import' ? 'Imported from a CSV file' : 'Added with Add past pieces'}, so it isn't counted for short gaps.
            </p>
          )}
          <label className="field">
            <span className="field-label">When (Toronto time)</span>
            <input type="datetime-local" required value={when} max={toLocalInput(Date.now())} onChange={(e) => setWhen(e.target.value)} />
          </label>
          <FlavorPicker name="edit-flavor" label="Flavour" options={options} value={flavor} looks={looks} onChange={setFlavor} />
          <label className="field">
            <span className="field-label">
              Note <span className={`counter ${count > NOTE_MAX ? 'is-over' : ''}`}>{count}/{NOTE_MAX}</span>
            </span>
            <textarea
              rows={2}
              maxLength={NOTE_MAX * 2}
              value={note}
              autoFocus={focusNote}
              placeholder="e.g. after lunch, stressed, driving"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirming(true)} disabled={busy}>
              Delete
            </button>
            <span className="spacer" />
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy || count > NOTE_MAX}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
