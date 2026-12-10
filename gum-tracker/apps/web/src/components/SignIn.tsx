import { useState, type ClipboardEvent, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/time';
import {
  LINK_PROBLEMS,
  RATE_LIMITED,
  clearPending,
  isEmailRateLimited,
  isExpiredOrInvalid,
  loadPending,
  parsePastedSignIn,
  savePending,
} from '../lib/signInLink';
import { GumMark } from './Icons';

const EMAIL_KEY = 'gum.email';
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL ?? '';
const CODE_PROBLEM = 'That code is wrong or has expired. Send a new one.';

export function SignIn() {
  // If a code was sent in the last hour (and iOS reloaded the app while you were in Mail),
  // come back on the "enter the code or paste the link" step.
  const [pending] = useState(() => loadPending(localStorage));
  const [email, setEmail] = useState(() => pending ?? localStorage.getItem(EMAIL_KEY) ?? '');
  const [code, setCode] = useState('');
  const [link, setLink] = useState('');
  const [step, setStep] = useState<'email' | 'code'>(pending ? 'code' : 'email');
  // False when you skipped ahead with "I already have a link or code" (nothing was just sent).
  const [sent, setSent] = useState(Boolean(pending));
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
      savePending(localStorage, email.trim());
      setLink('');
      setCode('');
      setSent(true);
      setStep('code');
    } catch (err) {
      const msg = errorMessage(err);
      const { code, status } = (err ?? {}) as { code?: string; status?: number };
      setError(
        /signups? not allowed/i.test(msg)
          ? 'That email has no account here. Gum Tracker is single-user.'
          : isEmailRateLimited(msg, code, status)
            ? RATE_LIMITED
            : navigator.onLine
              ? msg
              : "You're offline. Connect to sign in.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function run(check: () => Promise<{ error: unknown }>, expiredMessage: string) {
    setBusy(true);
    setError(null);
    try {
      const { error } = await check();
      if (error) throw error;
      clearPending(localStorage); // signed in: the app switches to the dashboard
    } catch (err) {
      const msg = errorMessage(err);
      const code = (err as { code?: string } | null)?.code;
      setError(isExpiredOrInvalid(msg, code) ? expiredMessage : navigator.onLine ? msg : "You're offline. Connect to sign in.");
    } finally {
      setBusy(false);
    }
  }

  const verifyCode = (token: string) => {
    if (!email.trim()) {
      setError('Tap Change email, enter your email, then come back and type the code.');
      return Promise.resolve();
    }
    return run(() => supabase.auth.verifyOtp({ email: email.trim(), token, type: 'email' }), CODE_PROBLEM);
  };

  // Go straight to the paste step without sending an email: for a link or code you already have
  // (from an earlier email, or when the hourly email limit is used up).
  function haveLinkOrCode() {
    if (email.trim()) localStorage.setItem(EMAIL_KEY, email.trim());
    savePending(localStorage, email.trim());
    setError(null);
    setSent(false);
    setStep('code');
  }

  async function verifyLink(text: string) {
    const parsed = parsePastedSignIn(text, SUPABASE_URL);
    if (parsed.kind === 'code') {
      setCode(parsed.code);
      return verifyCode(parsed.code);
    }
    if (parsed.kind === 'error') {
      setError(LINK_PROBLEMS[parsed.problem]);
      return;
    }
    return run(() => supabase.auth.verifyOtp({ token_hash: parsed.tokenHash, type: parsed.type }), LINK_PROBLEMS.used);
  }

  function onCodeSubmit(e: FormEvent) {
    e.preventDefault();
    void verifyCode(code.trim());
  }

  function onLinkSubmit(e: FormEvent) {
    e.preventDefault();
    void verifyLink(link);
  }

  // Pasting a sign-in link into the box signs in straight away.
  function onLinkPaste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text');
    if (parsePastedSignIn(text, SUPABASE_URL).kind !== 'link') return; // let the paste happen as usual
    e.preventDefault();
    setLink(text.trim());
    void verifyLink(text);
  }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      setLink(text.trim());
      await verifyLink(text);
    } catch {
      setError('Touch and hold the box below, tap Paste, then tap Sign in with link.');
    }
  }

  function changeEmail() {
    clearPending(localStorage);
    setError(null);
    setStep('email');
  }

  return (
    <main className="signin">
      <div className="signin-card card">
        <GumMark size={64} />
        <h1 className="signin-title">Gum Tracker</h1>
        {step === 'email' ? (
          <form onSubmit={sendCode} className="stack">
            <p className="muted">Sign in with your email. We'll email you a sign-in link.</p>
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
              {busy ? 'Sending…' : 'Email me a link'}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={haveLinkOrCode}>
              I already have a link or code
            </button>
          </form>
        ) : (
          <div className="stack">
            <p className="muted">
              {sent ? (
                <>
                  We emailed <strong>{email}</strong>. Paste the sign-in link from that email below, or type its code if it
                  has one.
                </>
              ) : (
                <>Paste the newest sign-in link from your email below, or type its code.</>
              )}{' '}
              Don't open the link: on iPhone that signs in Safari, not this app.
            </p>

            <form onSubmit={onLinkSubmit} className="stack" aria-label="Sign in with the link">
              <label className="field">
                <span className="field-label">Sign-in link from the email</span>
                <input
                  className="link-input"
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  placeholder="https://…/auth/v1/verify?token=…"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  onPaste={onLinkPaste}
                />
              </label>
              <p className="muted small">In Mail, touch and hold the link, tap Copy Link, then come back and paste it.</p>
              <div className="button-row">
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void pasteFromClipboard()}>
                  Paste link
                </button>
                <button className="btn btn-primary" disabled={busy || !link.trim()}>
                  {busy && link ? 'Checking…' : 'Sign in with link'}
                </button>
              </div>
            </form>

            <div className="or-divider" role="separator">
              <span>or</span>
            </div>

            <form onSubmit={onCodeSubmit} className="stack" aria-label="Sign in with the code">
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
                />
              </label>
              <button className="btn btn-primary" disabled={busy || code.length < 6}>
                {busy && !link ? 'Checking…' : 'Sign in with code'}
              </button>
            </form>

            <div className="row-between">
              <button type="button" className="btn btn-ghost" onClick={changeEmail}>
                Change email
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void sendCode()}>
                Send again
              </button>
            </div>
          </div>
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
