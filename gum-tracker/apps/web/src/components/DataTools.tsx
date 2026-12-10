import { useRef, useState } from 'react';
import { dateKey } from '@gum/stats';
import { planImport, readImport, toCsv, type ImportProblem, type ImportRow } from '../lib/csv';
import { errorMessage } from '../lib/time';
import type { Piece } from '../lib/types';
import { Modal } from './Modal';

interface Props {
  online: boolean;
  fetchAll: () => Promise<Piece[]>;
  importRows: (rows: ImportRow[], onProgress?: (done: number) => void) => Promise<number>;
  notify: (msg: string, tone?: 'default' | 'error') => void;
}

interface Plan {
  fileName: string;
  toInsert: ImportRow[];
  duplicates: number;
  problems: ImportProblem[];
  notesShortened: number;
}

async function saveFile(name: string, text: string) {
  const file = new File([text], name, { type: 'text/csv' });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function DataTools({ online, fetchAll, importRows, notify }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);

  async function exportCsv() {
    setBusy('Exporting…');
    try {
      const all = await fetchAll();
      await saveFile(`gum-tracker-${dateKey(Date.now())}.csv`, toCsv(all));
      notify(`Exported ${all.length} piece${all.length === 1 ? '' : 's'}.`);
    } catch (e) {
      notify(`Export failed: ${errorMessage(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function pickFile(file: File) {
    setBusy('Reading file…');
    try {
      const parsed = readImport(await file.text(), Date.now());
      const existing = (await fetchAll()).map((p) => Date.parse(p.chewed_at));
      const { toInsert, duplicates } = planImport(parsed.rows, existing);
      if (!toInsert.length) {
        notify(
          `Nothing new to import${duplicates ? `: ${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped` : ''}${parsed.problems.length ? `, ${parsed.problems.length} unreadable row(s)` : ''}.`,
        );
      } else {
        setPlan({ fileName: file.name, toInsert, duplicates, problems: parsed.problems, notesShortened: parsed.notesShortened });
      }
    } catch (e) {
      notify(`Couldn't read that file: ${errorMessage(e)}`, 'error');
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function runImport() {
    if (!plan) return;
    const { toInsert } = plan;
    setPlan(null);
    setBusy(`Importing 0 of ${toInsert.length}…`);
    try {
      const n = await importRows(toInsert, (done) => setBusy(`Importing ${done} of ${toInsert.length}…`));
      notify(`Imported ${n} piece${n === 1 ? '' : 's'}.`);
    } catch (e) {
      notify(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  const n = plan?.toInsert.length ?? 0;
  return (
    <section className="card" aria-labelledby="data-h">
      <h2 id="data-h" className="card-title">
        Your data
      </h2>
      <p className="muted small">
        CSV with the header <code>date,time,note,iso</code>. Import uses the <code>iso</code> column and skips pieces
        with exactly the same time as one you already have.
      </p>
      <div className="button-row">
        <button type="button" className="btn btn-secondary" onClick={exportCsv} disabled={!!busy || !online}>
          Export CSV
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => fileRef.current?.click()} disabled={!!busy || !online}>
          Import CSV
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void pickFile(f);
          }}
        />
      </div>
      {busy && (
        <p className="muted small" role="status">
          {busy}
        </p>
      )}
      {!online && <p className="muted small">Export and import need a connection.</p>}

      <Modal open={plan !== null} title={`Import ${n} piece${n === 1 ? '' : 's'}?`} onClose={() => setPlan(null)}>
        {plan && (
          <div className="stack">
            <p className="muted">From {plan.fileName}:</p>
            <ul className="import-summary">
              <li>
                <strong>{n}</strong> new piece{n === 1 ? '' : 's'} will be added
              </li>
              {plan.duplicates > 0 && (
                <li>
                  {plan.duplicates} duplicate{plan.duplicates === 1 ? '' : 's'} skipped (same exact time)
                </li>
              )}
              {plan.notesShortened > 0 && <li>{plan.notesShortened} long note(s) shortened to 140 characters</li>}
              {plan.problems.length > 0 && (
                <li>
                  {plan.problems.length} row{plan.problems.length === 1 ? '' : 's'} skipped:{' '}
                  {plan.problems
                    .slice(0, 4)
                    .map((p) => `line ${p.line} (${p.reason})`)
                    .join(', ')}
                  {plan.problems.length > 4 ? '…' : ''}
                </li>
              )}
            </ul>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setPlan(null)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={runImport}>
                Import {n}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
