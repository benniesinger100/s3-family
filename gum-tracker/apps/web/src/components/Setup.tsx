import { useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { functionUrl, supabase } from '../lib/supabase';
import { CopyIcon } from './Icons';
// The Scriptable widget, bundled as text so it can be copied straight into Scriptable on the phone.
import widgetSource from '../../../../widgets/gum-widget.js?raw';

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <span className="field-label">{label}</span>
      <div className="copy-row">
        <code className="copy-value">{value}</code>
        <button
          type="button"
          className="icon-btn"
          aria-label={`Copy ${label}`}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <span className="copied">✓</span> : <CopyIcon width={20} height={20} />}
        </button>
      </div>
    </div>
  );
}

function CopyScript() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="copy-field">
      <span className="field-label">Scriptable widget script</span>
      <button
        type="button"
        className="btn btn-secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(widgetSource);
            setState('copied');
          } catch {
            setState('failed');
          }
        }}
      >
        <CopyIcon width={20} height={20} /> Copy widget script
      </button>
      <span className="muted small" role="status">
        {state === 'copied'
          ? 'Copied. In Scriptable, tap +, paste, name it "Gum" and run it once.'
          : state === 'failed'
            ? 'Could not copy. Use widgets/gum-widget.js from the repo instead.'
            : `Small, medium and large sizes, light and dark. ${widgetSource.split('\n').length} lines, from widgets/gum-widget.js.`}
      </span>
    </div>
  );
}

export function Setup({ session }: { session: Session }) {
  return (
    <section className="card" aria-labelledby="setup-h">
      <details className="setup">
        <summary>
          <h2 id="setup-h" className="card-title">
            Phone setup &amp; account
          </h2>
        </summary>
        <div className="stack">
          <p className="muted small">
            The Shortcuts (Peppermint, Wintermint) and the Scriptable widget need the API URL below plus your personal token. The token is
            never shown here: it lives only in Supabase secrets and on your phone (see the README).
          </p>
          <CopyField label="API URL" value={functionUrl} />
          <CopyField label="Dashboard URL" value={window.location.origin} />
          <CopyField label="Your user ID (GUM_OWNER_USER_ID)" value={session.user.id} />
          <CopyScript />
          <div className="row-between">
            <span className="muted small">Signed in as {session.user.email}</span>
            <button type="button" className="btn btn-ghost" onClick={() => void supabase.auth.signOut()}>
              Sign out
            </button>
          </div>
        </div>
      </details>
    </section>
  );
}
