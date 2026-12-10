import { useNow } from '../lib/useNow';
import { formatElapsed } from '../lib/time';
import { GumMark } from './Icons';

/** Digits in fixed-width cells so the ticking timer doesn't jiggle. */
function Ticker({ text }: { text: string }) {
  return (
    <span className="ticker" aria-hidden="true">
      {[...text].map((ch, i) => (
        <span key={i} className={/\d/.test(ch) ? 'tick-digit' : 'tick-sep'}>
          {ch}
        </span>
      ))}
    </span>
  );
}

function SinceTimer({ lastMs, loading }: { lastMs: number | null; loading: boolean }) {
  const now = useNow(1000);
  if (loading) {
    return (
      <div className="since" aria-busy="true">
        <div className="since-value since-empty">–:––</div>
        <div className="since-label">Loading…</div>
      </div>
    );
  }
  if (lastMs === null) {
    return (
      <div className="since">
        <div className="since-value since-empty">No pieces yet</div>
        <div className="since-label">Tap the button when you start one</div>
      </div>
    );
  }
  const text = formatElapsed(now - lastMs);
  const minutes = Math.floor(Math.max(0, now - lastMs) / 60000);
  return (
    <div className="since" role="timer" aria-label={`${Math.floor(minutes / 60)} hours ${minutes % 60} minutes since your last piece`}>
      <div className="since-value">
        <Ticker text={text} />
      </div>
      <div className="since-label">since your last piece</div>
    </div>
  );
}

interface HeroProps {
  lastMs: number | null;
  over: boolean;
  loading: boolean;
  onLog: () => void;
}

export function Hero({ lastMs, over, loading, onLog }: HeroProps) {
  return (
    <section className="card hero" aria-label="Log a piece">
      <SinceTimer lastMs={lastMs} loading={loading} />
      <button type="button" className={`new-piece ${over ? 'is-over' : ''}`} onClick={onLog}>
        <GumMark size={54} />
        <span>New piece</span>
      </button>
    </section>
  );
}
