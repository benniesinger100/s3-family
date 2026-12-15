import { useState, type FormEvent } from 'react';
import { MAX_COUNT, NOTE_MAX, staggeredTimes, validateLogInput } from '@gum/stats';
import type { FlavorLooks } from '../lib/flavors';
import { toLocalInput } from '../lib/time';
import { FlavorPicker } from './FlavorPicker';
import { MinusIcon, PlusIcon } from './Icons';

interface Props {
  onAdd: (times: number[], note: string | null, chewedAtMs: number, flavor: string | null) => Promise<void>;
  flavors: string[];
  /** The switch's flavour: the default here until another one is picked. */
  flavor: string;
  looks: FlavorLooks;
}

export function AddPast({ onAdd, flavors, flavor, looks }: Props) {
  const [when, setWhen] = useState(() => toLocalInput(Date.now()));
  const [count, setCount] = useState(1);
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = picked !== null && flavors.includes(picked) ? picked : flavor;
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const now = Date.now();
    const parsed = validateLogInput({ chewed_at: when, count, note }, now);
    if (!parsed.ok) return setError(parsed.message.replace('chewed_at', 'The time'));
    setError(null);
    setBusy(true);
    try {
      await onAdd(staggeredTimes(parsed.value.chewedAtMs, parsed.value.count), parsed.value.note, parsed.value.chewedAtMs, chosen);
      setCount(1);
      setPicked(null);
      setNote('');
      setWhen(toLocalInput(Date.now()));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="past-h">
      <h2 id="past-h" className="card-title">
        Add past pieces
      </h2>
      <p className="muted small">Forgot to tap? Add them here. Several pieces are spaced a minute apart.</p>
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span className="field-label">When (Toronto time)</span>
          <input
            type="datetime-local"
            required
            value={when}
            max={toLocalInput(Date.now())}
            onFocus={(e) => (e.currentTarget.max = toLocalInput(Date.now()))}
            onChange={(e) => setWhen(e.target.value)}
          />
        </label>
        <div className="row-between">
          <span className="field-label" id="qty-label">
            How many
          </span>
          <div className="stepper" role="group" aria-labelledby="qty-label">
            <button type="button" className="icon-btn" aria-label="One fewer" disabled={count <= 1} onClick={() => setCount((c) => c - 1)}>
              <MinusIcon />
            </button>
            <output className="stepper-value">{count}</output>
            <button type="button" className="icon-btn" aria-label="One more" disabled={count >= MAX_COUNT} onClick={() => setCount((c) => c + 1)}>
              <PlusIcon />
            </button>
          </div>
        </div>
        <FlavorPicker name="past-flavor" label="Flavour" options={flavors} value={chosen} looks={looks} onChange={(f) => setPicked(f)} />
        <label className="field">
          <span className="field-label">Note (optional)</span>
          <input type="text" maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. at the movies" />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Adding…' : `Add ${count} piece${count === 1 ? '' : 's'}`}
        </button>
      </form>
    </section>
  );
}
