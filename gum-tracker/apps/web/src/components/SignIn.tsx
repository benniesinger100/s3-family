import { useState, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/time';
import { GumMark } from './Icons';

const EMAIL_KEY = 'gum.email';

export function SignIn() {
  const [email, setEmail] = useState(() => localStorage.getItem(EMAIL_KEY) ?? '');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: email.trim(),
        options: { emailRedirectTo: window.location.origin },
      });
      if (error) throw error;
      localStorage.setItem(EMAIL_KEY, email.trim());
      setStep('code');
    } catch (err) {
      const msg = errorMessage(err);
      setError(
        /signups? not allowed/i.test(msg)
          ? 'That email has no account here. Gum Tracker is single-user.'
          : navigator.onLine
            ? msg
            : "You're offline. Connect to sign in.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' });
      if (error) throw error;
    } catch (err) {
      setError(/expired|invalid/i.test(errorMessage(err)) ? 'That code is wrong or has expired. Send a new one.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <div className="signin-card card">
        <GumMark size={64} />
        <h1 className="signin-title">Gum Tracker</h1>
        {step === 'email' ? (
          <form onSubmit={sendCode} className="stack">
            <p className="muted">Sign in with your email. We'll send you a one-time code.</p>
            <label className="field">
              <span className="field-label">Email</span>
              <input
                type="email"
                required
                autoComplete="email"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </label>
            <button className="btn btn-primary" disabled={busy || !email.trim()}>
              {busy ? 'Sending…' : 'Email me a code'}
            </button>
          </form>
        ) : (
          <form onSubmit={verify} className="stack">
            <p className="muted">
              We sent a code to <strong>{email}</strong>. Type it here. On iPhone, use the code rather than the link,
              so you're signed in inside this app.
            </p>
            <label className="field">
              <span className="field-label">Code from the email</span>
              <input
                className="code-input"
                required
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6,10}"
                maxLength={10}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                autoFocus
              />
            </label>
            <button className="btn btn-primary" disabled={busy || code.length < 6}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
            <div className="row-between">
              <button type="button" className="btn btn-ghost" onClick={() => setStep('email')}>
                Change email
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void sendCode()}>
                Send again
              </button>
            </div>
          </form>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
