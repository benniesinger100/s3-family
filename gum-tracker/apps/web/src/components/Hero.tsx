import { formatCountdown } from '@gum/stats';
import { useNow } from '../lib/useNow';
import { formatElapsed } from '../lib/time';
import type { FlavorLooks } from '../lib/flavors';
import { FlavorPicker } from './FlavorPicker';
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
  /** The N-minute mark after the last piece (epoch ms), or null when it doesn't apply. */
  quickUntil: number | null;
  /** N, for the "30-min mark" wording. */
  quickMinutes: number;
  /** The flavours to pick from, the one picked (saved with each tap) and how to draw them. */
  flavors: string[];
  flavor: string;
  looks: FlavorLooks;
  onFlavor: (flavor: string) => void;
  onLog: () => void;
}

/**
 * The big button. Until N minutes have passed since the last piece it turns red and
 * shows "30-min mark in 18:24", ticking every second; it still logs (a warning, not a
 * lock). The words say it too, so the meaning never rests on the colour alone.
 */
function NewPieceButton({ over, quickUntil, quickMinutes, onLog }: Pick<HeroProps, 'over' | 'quickUntil' | 'quickMinutes' | 'onLog'>) {
  const tick = useNow(1000);
  // The tick can be up to a second old when a new piece arrives: read the clock now, so the
  // countdown starts at 30:00 and never shows more than N minutes.
  const now = Math.max(tick, Date.now());
  const remaining = quickUntil === null ? 0 : Math.min(quickUntil - now, quickMinutes * 60_000);
  const quick = remaining > 0;
  const countdown = quick ? formatCountdown(remaining) : '';
  return (
    <button
      type="button"
      className={`new-piece ${quick ? 'is-quick' : over ? 'is-over' : ''}`}
      onClick={onLog}
      aria-describedby={quick ? 'quick-note' : undefined}
    >
      <GumMark size={quick ? 44 : 54} />
      <span>New piece</span>
      {quick && (
        <span className="quick-countdown" id="quick-note">
          <span className="quick-countdown-label">{quickMinutes}-min mark in</span>{' '}
          <span className="quick-countdown-time" role="timer">
            {countdown}
          </span>
        </span>
      )}
    </button>
  );
}

export function Hero({ lastMs, over, loading, quickUntil, quickMinutes, flavors, flavor, looks, onFlavor, onLog }: HeroProps) {
  return (
    <section className="card hero" aria-label="Log a piece">
      <SinceTimer lastMs={lastMs} loading={loading} />
      <FlavorPicker
        name="hero-flavor"
        label="Flavour for new pieces"
        hideLabel
        // Two flavours make a pill switch; more wrap as chips so they fit a phone screen.
        size={flavors.length > 2 ? 'small' : 'large'}
        options={flavors}
        value={flavor}
        looks={looks}
        onChange={(f) => f && onFlavor(f)}
      />
      <NewPieceButton over={over} quickUntil={loading ? null : quickUntil} quickMinutes={quickMinutes} onLog={onLog} />
    </section>
  );
}
