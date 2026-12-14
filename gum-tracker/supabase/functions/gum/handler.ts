// Request handling for the "gum" Edge Function.
//
// Uses only web-standard APIs (Request, Response, crypto.subtle) so it can be
// unit-tested under Node with an in-memory store; index.ts wires it to Deno
// and Supabase.

import {
  DAY_MS,
  MINUTE_MS,
  UNDO_WINDOW_MS,
  WIDGET_HOUR_DAYS,
  WIDGET_RECENT,
  addDays,
  computeSummary,
  computeWidget,
  dateKey,
  formatClock,
  formatDayShort,
  staggeredTimes,
  startOfDay,
  todayPhrase,
  toIso,
  validateLogInput,
  type PieceSource,
  type Summary,
} from '../_shared/stats.ts';

export interface PieceRow {
  id: string;
  chewed_at: string;
  note: string | null;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface UserSettings {
  daily_limit: number | null;
  quick_repeat_minutes: number | null;
}

/** Everything the handler needs from the database, scoped by user id. */
export interface GumStore {
  /** The user's settings row, or null if they never changed a setting. */
  getSettings(userId: string): Promise<UserSettings | null>;
  /** chewed_at and source of every piece with chewed_at >= sinceIso, oldest first. */
  listPiecesSince(userId: string, sinceIso: string): Promise<{ chewed_at: string; source: PieceSource | null }[]>;
  firstChewedAt(userId: string): Promise<string | null>;
  lastChewedAt(userId: string): Promise<string | null>;
  /** The most recent pieces by chewed_at, newest first. */
  listRecent(userId: string, limit: number): Promise<PieceRow[]>;
  insertPieces(userId: string, rows: { chewed_at: string; note: string | null; source: PieceSource }[]): Promise<PieceRow[]>;
  /** Delete the most recently logged piece (by created_at) logged at or after sinceIso. */
  deleteLatestLoggedSince(userId: string, sinceIso: string): Promise<PieceRow | null>;
  rateLimitHit(bucket: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

export interface HandlerConfig {
  store: GumStore;
  /** Value of the GUM_API_TOKEN secret. */
  apiToken: string | undefined;
  /** Value of the GUM_OWNER_USER_ID secret. */
  ownerUserId: string | undefined;
  /** Browser origins allowed by CORS (the dashboard). */
  allowedOrigins: string[];
  /** Requests per minute for the owner. */
  rateLimitPerMinute?: number;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

const MIN_TOKEN_LENGTH = 32;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTES: Record<string, string> = { log: 'POST', summary: 'GET', widget: 'GET', undo: 'POST' };
/** A single /log within this long of now is a tap; back-dated or batched pieces are backfill. */
const TAP_WINDOW_MS = 2 * MINUTE_MS;

/**
 * How a POST /log counts for short gaps: a plain "log it now" (the Shortcut's normal call)
 * is a tap; a back-dated piece or a batch (count > 1, spaced a minute apart) is backfill,
 * like the dashboard's "Add past pieces".
 */
export function logSource(chewedAtMs: number, count: number, nowMs: number): PieceSource {
  return count === 1 && Math.abs(nowMs - chewedAtMs) <= TAP_WINDOW_MS ? 'tap' : 'backfill';
}

class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** Constant-time string comparison: hash both sides, then compare digests without early exit. */
export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const va = new Uint8Array(da);
  const vb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

/** "/functions/v1/gum/log", "/gum/log" or "/log" → "log". */
export function routeOf(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  const i = parts.lastIndexOf('gum');
  const rest = i >= 0 ? parts.slice(i + 1) : parts;
  return rest.join('/');
}

export function createHandler(cfg: HandlerConfig): (req: Request) => Promise<Response> {
  const now = cfg.now ?? (() => Date.now());
  const log = cfg.log ?? ((msg, extra) => console.log(JSON.stringify({ msg, ...extra })));
  const perMinute = cfg.rateLimitPerMinute ?? 30;
  const allowed = new Set(cfg.allowedOrigins.map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean));

  function corsHeaders(origin: string | null): Record<string, string> {
    if (!origin || !allowed.has(origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
      'Access-Control-Max-Age': '86400',
    };
  }

  function json(status: number, body: unknown, origin: string | null, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Vary: 'Origin',
        ...corsHeaders(origin),
        ...headers,
      },
    });
  }

  async function summaryFor(userId: string, atMs: number): Promise<Summary> {
    const today = dateKey(atMs);
    // 14 full days for the averages + today.
    const since = toIso(startOfDay(addDays(today, -14)));
    const [settings, pieces, first, last] = await Promise.all([
      cfg.store.getSettings(userId),
      cfg.store.listPiecesSince(userId, since),
      cfg.store.firstChewedAt(userId),
      cfg.store.lastChewedAt(userId),
    ]);
    return computeSummary({
      pieces,
      now: atMs,
      dailyLimit: settings?.daily_limit,
      quickRepeatMinutes: settings?.quick_repeat_minutes,
      firstChewedAt: first,
      lastChewedAt: last,
    });
  }

  async function readJson(req: Request): Promise<unknown> {
    const text = await req.text();
    if (!text.trim()) return {};
    if (text.length > 4096) throw new HttpError(413, 'body_too_large', 'Request body is too large.');
    try {
      return JSON.parse(text);
    } catch {
      throw new HttpError(400, 'invalid_json', 'Body is not valid JSON. Send {} or e.g. {"note": "after lunch"}.');
    }
  }

  async function handleLog(req: Request, userId: string) {
    const t = now();
    const parsed = validateLogInput(await readJson(req), t);
    if (!parsed.ok) {
      throw new HttpError(400, parsed.error, parsed.message, parsed.field ? { field: parsed.field } : {});
    }
    const { note, chewedAtMs, count } = parsed.value;
    const source = logSource(chewedAtMs, count, t);
    const rows = staggeredTimes(chewedAtMs, count).map((ms) => ({ chewed_at: toIso(ms), note, source }));
    const logged = await cfg.store.insertPieces(userId, rows);
    const summary = await summaryFor(userId, t);

    const loggedDay = dateKey(chewedAtMs);
    const what = count === 1 ? 'Logged' : `Logged ${count} pieces`;
    const when = loggedDay === summary.date ? '' : ` for ${formatDayShort(loggedDay)}`;
    return { status: 201, body: { ...summary, logged, message: `${what}${when}. ${cap(todayPhrase(summary))}.` } };
  }

  function summaryMessage(summary: Summary, atMs: number): string {
    const since = summary.last_chewed_at
      ? ` Last piece ${formatAgo(atMs - Date.parse(summary.last_chewed_at))}.`
      : ' No pieces logged yet.';
    return `${cap(todayPhrase(summary))}.${since}`;
  }

  async function handleSummary(userId: string) {
    const t = now();
    const summary = await summaryFor(userId, t);
    return { status: 200, body: { ...summary, message: summaryMessage(summary, t) } };
  }

  // Everything the large widget shows, in one call (one rate-limit hit per widget refresh).
  async function handleWidget(userId: string) {
    const t = now();
    // 30 days for the hour strip; that also covers the 15 days the averages need.
    const since = toIso(startOfDay(addDays(dateKey(t), -(Math.max(WIDGET_HOUR_DAYS, 15) - 1))));
    const [settings, pieces, first, recent] = await Promise.all([
      cfg.store.getSettings(userId),
      cfg.store.listPiecesSince(userId, since),
      cfg.store.firstChewedAt(userId),
      cfg.store.listRecent(userId, WIDGET_RECENT),
    ]);
    const data = computeWidget({
      pieces,
      now: t,
      dailyLimit: settings?.daily_limit,
      quickRepeatMinutes: settings?.quick_repeat_minutes,
      firstChewedAt: first,
      recent,
    });
    return { status: 200, body: { ...data, message: summaryMessage(data, t) } };
  }

  async function handleUndo(userId: string) {
    const t = now();
    const removed = await cfg.store.deleteLatestLoggedSince(userId, toIso(t - UNDO_WINDOW_MS));
    const summary = await summaryFor(userId, t);
    if (!removed) {
      throw new HttpError(404, 'nothing_to_undo', 'Nothing was logged in the last 10 minutes, so there is nothing to undo.', { ...summary });
    }
    const day = dateKey(removed.chewed_at);
    const label = day === summary.date ? formatClock(removed.chewed_at) : `${formatDayShort(day)} ${formatClock(removed.chewed_at)}`;
    return {
      status: 200,
      body: { ...summary, undone: removed, message: `Removed the ${label} piece. ${cap(todayPhrase(summary))}.` },
    };
  }

  return async function handle(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');
    try {
      // CORS: only the dashboard origin may call from a browser.
      if (origin && !allowed.has(origin)) {
        throw new HttpError(403, 'origin_not_allowed', 'This origin is not allowed to call the Gum API.');
      }
      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { ...corsHeaders(origin), Vary: 'Origin' } });
      }

      const route = routeOf(new URL(req.url).pathname);
      const method = ROUTES[route];
      if (!method) {
        throw new HttpError(404, 'not_found', 'Unknown endpoint. Use POST /log, GET /summary, GET /widget or POST /undo.');
      }
      if (req.method !== method) {
        throw new HttpError(405, 'method_not_allowed', `Use ${method} /${route}.`, {}, { Allow: `${method}, OPTIONS` });
      }

      // Server configuration must be sane before any token is accepted.
      if (!cfg.apiToken || cfg.apiToken.length < MIN_TOKEN_LENGTH || !cfg.ownerUserId || !UUID_RE.test(cfg.ownerUserId)) {
        log('misconfigured', { hasToken: !!cfg.apiToken, hasOwner: !!cfg.ownerUserId });
        throw new HttpError(500, 'server_misconfigured', 'The server is missing GUM_API_TOKEN or GUM_OWNER_USER_ID. See the README.');
      }

      const header = req.headers.get('authorization') ?? '';
      const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
      if (!match) {
        throw new HttpError(401, 'unauthorized', 'Missing token. Send the header "Authorization: Bearer <your GUM_API_TOKEN>".', {}, { 'WWW-Authenticate': 'Bearer' });
      }
      if (!(await timingSafeEqualStr(match[1], cfg.apiToken))) {
        throw new HttpError(401, 'unauthorized', 'Invalid token.', {}, { 'WWW-Authenticate': 'Bearer' });
      }

      const userId = cfg.ownerUserId;
      try {
        const rl = await cfg.store.rateLimitHit(`gum:${userId}`, perMinute, 60);
        if (!rl.allowed) {
          throw new HttpError(429, 'rate_limited', `Too many requests. Try again in ${rl.retryAfterSeconds}s.`, {}, { 'Retry-After': String(rl.retryAfterSeconds) });
        }
      } catch (e) {
        if (e instanceof HttpError) throw e;
        log('rate_limit_unavailable', { error: String(e) }); // fail open
      }

      const result =
        route === 'log'
          ? await handleLog(req, userId)
          : route === 'undo'
            ? await handleUndo(userId)
            : route === 'widget'
              ? await handleWidget(userId)
              : await handleSummary(userId);
      return json(result.status, result.body, origin);
    } catch (e) {
      if (e instanceof HttpError) {
        return json(e.status, { error: e.code, message: e.message, ...e.extra }, origin, e.headers);
      }
      log('unhandled_error', { error: e instanceof Error ? e.message : String(e) });
      return json(500, { error: 'internal', message: 'Something went wrong on the server. Try again.' }, origin);
    }
  };
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatAgo(ms: number): string {
  if (ms < 60_000) return 'just now';
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (ms < DAY_MS) return `${h} h ${min % 60} min ago`;
  const d = Math.floor(ms / DAY_MS);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}
