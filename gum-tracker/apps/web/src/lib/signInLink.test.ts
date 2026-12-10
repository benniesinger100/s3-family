import { describe, expect, it } from 'vitest';
import {
  LINK_PROBLEMS,
  PENDING_KEY,
  PENDING_TTL_MS,
  clearPending,
  isEmailRateLimited,
  isExpiredOrInvalid,
  loadPending,
  parsePastedSignIn,
  savePending,
} from './signInLink';

const SUPA = 'https://abcdefghijklmnopqrst.supabase.co';
const HASH = '5f1c0a9e8b7d6c5b4a3928170f6e5d4c3b2a19087f6e5d4c3b2a1908'; // 56 hex chars, like Supabase's
const verifyLink = (token = HASH, type = 'magiclink', host = 'abcdefghijklmnopqrst.supabase.co') =>
  `https://${host}/auth/v1/verify?token=${token}&type=${type}&redirect_to=https://gum.example.app`;

describe('parsePastedSignIn', () => {
  it('reads the token hash and type from the link Supabase emails', () => {
    expect(parsePastedSignIn(verifyLink(), SUPA)).toEqual({ kind: 'link', tokenHash: HASH, type: 'magiclink' });
  });

  it('keeps the type the link says, and falls back to "email" when it says nothing usable', () => {
    expect(parsePastedSignIn(verifyLink(HASH, 'signup'), SUPA)).toMatchObject({ type: 'signup' });
    expect(parsePastedSignIn(verifyLink(HASH, 'nonsense'), SUPA)).toMatchObject({ type: 'email' });
    const noType = `https://abcdefghijklmnopqrst.supabase.co/auth/v1/verify?token=${HASH}`;
    expect(parsePastedSignIn(noType, SUPA)).toMatchObject({ kind: 'link', type: 'email' });
  });

  it('accepts a token_hash link that points at the app itself (custom email templates)', () => {
    const link = `https://gum.example.app/?token_hash=${HASH}&type=email`;
    expect(parsePastedSignIn(link, SUPA)).toEqual({ kind: 'link', tokenHash: HASH, type: 'email' });
  });

  it('ignores whitespace and text around the link', () => {
    expect(parsePastedSignIn(`  \n${verifyLink()}\n `, SUPA)).toMatchObject({ kind: 'link', tokenHash: HASH });
    expect(parsePastedSignIn(`Sign in <${verifyLink()}>.`, SUPA)).toMatchObject({ kind: 'link', tokenHash: HASH });
    expect(parsePastedSignIn(`Follow this link: (${verifyLink()})`, SUPA)).toMatchObject({ kind: 'link', tokenHash: HASH });
  });

  it('unwraps links rewritten by Outlook Safe Links and Google redirects', () => {
    const safe = `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(verifyLink())}&data=05%7C02%7Cx&sdata=abc&reserved=0`;
    expect(parsePastedSignIn(safe, SUPA)).toEqual({ kind: 'link', tokenHash: HASH, type: 'magiclink' });
    const google = `https://www.google.com/url?q=${encodeURIComponent(verifyLink())}&sa=D&source=editors`;
    expect(parsePastedSignIn(google, SUPA)).toMatchObject({ kind: 'link', tokenHash: HASH });
    // Wrapped twice, the inner one double-encoded.
    const twice = `https://wrap.example/?u=${encodeURIComponent(encodeURIComponent(safe))}`;
    expect(parsePastedSignIn(twice, SUPA)).toMatchObject({ kind: 'link', tokenHash: HASH });
  });

  it('treats a code pasted into the link box as a code', () => {
    expect(parsePastedSignIn('62129501', SUPA)).toEqual({ kind: 'code', code: '62129501' });
    expect(parsePastedSignIn(' 621 295 ', SUPA)).toEqual({ kind: 'code', code: '621295' });
    expect(parsePastedSignIn('12345', SUPA)).toEqual({ kind: 'error', problem: 'not_a_link' }); // too short
  });

  it('explains an empty box and text that is not a link', () => {
    expect(parsePastedSignIn('   ', SUPA)).toEqual({ kind: 'error', problem: 'empty' });
    expect(parsePastedSignIn('hello there', SUPA)).toEqual({ kind: 'error', problem: 'not_a_link' });
  });

  it('rejects links that are not sign-in links', () => {
    for (const s of [
      'https://gum.example.app/',
      'https://example.com/reset?token=abcdefghijklmnopqrstuvwxyz', // a "token" that isn't Supabase's
      `https://abcdefghijklmnopqrst.supabase.co/auth/v1/verify?type=magiclink`, // token missing
      `https://abcdefghijklmnopqrst.supabase.co/auth/v1/verify?token=abc&type=magiclink`, // cut off
    ]) {
      expect(parsePastedSignIn(s, SUPA), s).toEqual({ kind: 'error', problem: 'not_sign_in_link' });
    }
  });

  it('spots a link that was already opened (error or session in the redirect)', () => {
    const expired = 'https://gum.example.app/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
    expect(parsePastedSignIn(expired, SUPA)).toEqual({ kind: 'error', problem: 'used' });
    const opened = 'https://gum.example.app/#access_token=eyJabc&expires_in=3600&refresh_token=xyz&token_type=bearer&type=magiclink';
    expect(parsePastedSignIn(opened, SUPA)).toEqual({ kind: 'error', problem: 'used' });
  });

  it("refuses a sign-in link for a different Supabase project", () => {
    expect(parsePastedSignIn(verifyLink(HASH, 'magiclink', 'zzzzzzzzzzzzzzzzzzzz.supabase.co'), SUPA)).toEqual({
      kind: 'error',
      problem: 'other_project',
    });
  });

  it('has a message for every problem', () => {
    for (const msg of Object.values(LINK_PROBLEMS)) expect(msg.length).toBeGreaterThan(10);
  });
});

describe('isExpiredOrInvalid', () => {
  it('matches what Supabase returns for used, expired or unknown tokens', () => {
    expect(isExpiredOrInvalid('Email link is invalid or has expired', 'otp_expired')).toBe(true);
    expect(isExpiredOrInvalid('Token has expired or is invalid')).toBe(true);
    expect(isExpiredOrInvalid('Failed to fetch')).toBe(false);
  });
});

describe('pending sign-in', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      raw: m,
    };
  };

  it('remembers the email for an hour, then forgets it', () => {
    const s = memory();
    savePending(s, 'me@example.com', 1_000);
    expect(loadPending(s, 1_000 + 5 * 60_000)).toBe('me@example.com');
    expect(loadPending(s, 1_000 + PENDING_TTL_MS)).toBeNull();
    expect(s.raw.has(PENDING_KEY)).toBe(false);
  });

  it('ignores junk, clock skew and a cleared entry', () => {
    const s = memory();
    s.setItem(PENDING_KEY, '{not json');
    expect(loadPending(s, 0)).toBeNull();
    savePending(s, 'me@example.com', 10_000);
    expect(loadPending(s, 5_000)).toBeNull(); // "sent" in the future
    savePending(s, 'me@example.com', 10_000);
    clearPending(s);
    expect(loadPending(s, 10_000)).toBeNull();
  });
});

describe('isEmailRateLimited', () => {
  it("spots Supabase's email rate limit by code, status or message", () => {
    expect(isEmailRateLimited('email rate limit exceeded', 'over_email_send_rate_limit', 429)).toBe(true);
    expect(isEmailRateLimited('email rate limit exceeded')).toBe(true);
    expect(isEmailRateLimited('For security purposes, you can only request this after 42 seconds.', undefined, 429)).toBe(true);
    expect(isEmailRateLimited('Signups not allowed for otp', 'otp_disabled', 422)).toBe(false);
  });
});
