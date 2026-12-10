// Paste-the-link sign-in. On the Free plan with Supabase's built-in email sender the sign-in
// email can't be customised, so it carries only a link, not a code. Opening that link signs in
// Safari, not the Home Screen app, so instead you copy the link and paste it into the app:
// we pull the token out of it here and verify it with supabase.auth.verifyOtp({ token_hash }).
//
// The link Supabase sends looks like
//   https://<ref>.supabase.co/auth/v1/verify?token=<token hash>&type=magiclink&redirect_to=<app>
// Mail security scanners (Outlook Safe Links, Google redirects) may wrap it in another URL, and
// people paste surrounding text along with it, so both are handled. Nothing here ever opens the link.
import type { EmailOtpType } from '@supabase/supabase-js';

export type LinkProblem = 'empty' | 'not_a_link' | 'not_sign_in_link' | 'used' | 'other_project';

export type PastedSignIn =
  | { kind: 'link'; tokenHash: string; type: EmailOtpType }
  | { kind: 'code'; code: string }
  | { kind: 'error'; problem: LinkProblem };

export const LINK_PROBLEMS: Record<LinkProblem, string> = {
  empty: 'Paste the sign-in link from the email first.',
  not_a_link: "That isn't a link. In the email, touch and hold Sign in, tap Copy Link, then paste it here.",
  not_sign_in_link:
    "That isn't the sign-in link. In the email, touch and hold Sign in, tap Copy Link, then paste it here.",
  used: 'That link was already used or has expired (opening it in Safari uses it up). Tap Send again, then copy the new link without opening it.',
  other_project: "That sign-in link is for a different app, not this Gum Tracker.",
};

const TYPES: Record<string, EmailOtpType> = {
  magiclink: 'magiclink',
  signup: 'signup',
  invite: 'invite',
  recovery: 'recovery',
  email: 'email',
  email_change: 'email_change',
};
// Supabase token hashes are hex (optionally "pkce_"-prefixed). Stay lenient about the exact
// format; the server is the judge. This only rejects values that clearly aren't a token.
const TOKEN = /^[A-Za-z0-9_-]{16,}$/;
const MAX_DEPTH = 3;

type Found = Extract<PastedSignIn, { kind: 'link' }> | { kind: 'error'; problem: LinkProblem } | null;

function paramsOf(url: URL): URLSearchParams[] {
  const out = [url.searchParams];
  if (url.hash.length > 1) out.push(new URLSearchParams(url.hash.slice(1)));
  return out;
}

function inspect(raw: string, supabaseHost: string, depth: number): Found {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const lists = paramsOf(url);

  // A link that was already opened: Supabase redirected with an error, or with a session
  // (that session went to the browser that opened it, not to this app).
  for (const p of lists) {
    if (p.get('error_code') === 'otp_expired' || p.get('error') === 'access_denied' || p.has('access_token')) {
      return { kind: 'error', problem: 'used' };
    }
  }

  // Supabase's own link carries `token` on /auth/v1/verify; a custom email template may link
  // straight to the app with `token_hash`. A `token` anywhere else is someone else's parameter.
  const isVerify = /\/auth\/v1\/verify\/?$/.test(url.pathname);
  const token = url.searchParams.get('token_hash') ?? (isVerify ? url.searchParams.get('token') : null);
  if (token && TOKEN.test(token)) {
    if (isVerify && supabaseHost && url.host.toLowerCase() !== supabaseHost) return { kind: 'error', problem: 'other_project' };
    return { kind: 'link', tokenHash: token, type: TYPES[url.searchParams.get('type') ?? ''] ?? 'email' };
  }

  // Wrapped links: look inside any parameter whose value is itself a URL.
  if (depth < MAX_DEPTH) {
    for (const p of lists) {
      for (const value of p.values()) {
        let inner = value.trim();
        if (/^https?%3A/i.test(inner)) {
          try {
            inner = decodeURIComponent(inner);
          } catch {
            continue;
          }
        }
        if (!/^https?:\/\//i.test(inner)) continue;
        const found = inspect(inner, supabaseHost, depth + 1);
        if (found) return found;
      }
    }
  }
  return null;
}

/**
 * Work out what was pasted: a sign-in link (returns its token hash and type), a code typed or
 * pasted into the link box, or a problem to explain.
 */
export function parsePastedSignIn(input: string, supabaseUrl: string): PastedSignIn {
  const text = input.trim();
  if (!text) return { kind: 'error', problem: 'empty' };

  const digits = text.replace(/[\s-]/g, '');
  if (/^\d{6,10}$/.test(digits)) return { kind: 'code', code: digits };

  let supabaseHost = '';
  try {
    supabaseHost = new URL(supabaseUrl).host.toLowerCase();
  } catch {
    /* no configured URL: skip the host check */
  }

  const urls = (text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? []).map((u) => u.replace(/[)\].,;:!?]+$/, ''));
  if (!urls.length) return { kind: 'error', problem: 'not_a_link' };
  for (const u of urls) {
    const found = inspect(u, supabaseHost, 0);
    if (found) return found;
  }
  return { kind: 'error', problem: 'not_sign_in_link' };
}

/** Errors from verifyOtp that mean "this link or code is no good any more". */
export function isExpiredOrInvalid(message: string, code?: string): boolean {
  return code === 'otp_expired' || /expired|invalid/i.test(message);
}

/** Supabase's built-in email sender allows only a few sign-in emails an hour per project. */
export function isEmailRateLimited(message: string, code?: string, status?: number): boolean {
  return code === 'over_email_send_rate_limit' || status === 429 || /rate limit|too many/i.test(message);
}

export const RATE_LIMITED =
  'Supabase only sends 2 sign-in emails an hour, and that limit is used up. If an earlier email arrived, tap ' +
  '"I already have a link or code" and paste its newest link. Otherwise try again in an hour.';

// ---------------------------------------------------------------------------------------------
// Pending sign-in: iOS can reload a Home Screen app while you're in Mail copying the link.
// Remember that a code was sent (and to whom) so the app comes back on the "paste it" screen
// instead of the email screen, where tapping the button again would invalidate the link.
// ---------------------------------------------------------------------------------------------

export const PENDING_KEY = 'gum.pendingSignIn';
/** Supabase sign-in links and codes last an hour by default. */
export const PENDING_TTL_MS = 60 * 60 * 1000;

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function savePending(store: KV, email: string, now = Date.now()): void {
  store.setItem(PENDING_KEY, JSON.stringify({ email, sentAt: now }));
}

/** The email a code was sent to, if that was less than an hour ago; otherwise null (and cleared). */
export function loadPending(store: KV, now = Date.now()): string | null {
  const raw = store.getItem(PENDING_KEY);
  if (!raw) return null;
  try {
    const { email, sentAt } = JSON.parse(raw) as { email?: unknown; sentAt?: unknown };
    if (typeof email === 'string' && email && typeof sentAt === 'number' && now - sentAt >= 0 && now - sentAt < PENDING_TTL_MS) {
      return email;
    }
  } catch {
    /* fall through */
  }
  store.removeItem(PENDING_KEY);
  return null;
}

export function clearPending(store: KV): void {
  store.removeItem(PENDING_KEY);
}
