/**
 * Gum Tracker: shared, pure stats + time-zone math.
 *
 * Used by BOTH the Supabase Edge Function (Deno) and the dashboard (Vite/React).
 * Rules for this file:
 *   - no imports, no I/O, no globals beyond standard JS (Intl, Date, Math)
 *   - every function takes `now` explicitly; nothing reads the clock itself
 *   - all "day" logic is America/Toronto calendar days, computed with Intl so it
 *     is correct across DST changes (23h spring-forward day, 25h fall-back day)
 *
 * The canonical copy lives in packages/stats/src/stats.ts. `npm run sync:stats`
 * copies it to supabase/functions/_shared/stats.ts for the Edge Function bundle.
 */

export const TIME_ZONE = 'America/Toronto';
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Furthest into the future a piece may be logged (clock-skew allowance). */
export const MAX_FUTURE_MS = MINUTE_MS;
/** Bounds for the `count` field when logging several pieces at once. */
export const MAX_COUNT = 10;
export const NOTE_MAX = 140;
export const LIMIT_MIN = 1;
export const LIMIT_MAX = 40;
export const DEFAULT_DAILY_LIMIT = 8;
/** A piece starting less than this many minutes after the previous one is a "short gap". */
export const DEFAULT_QUICK_REPEAT_MINUTES = 30;
export const QUICK_REPEAT_MIN = 5;
export const QUICK_REPEAT_MAX = 240;
/** How far back POST /undo looks (by when the piece was logged). */
export const UNDO_WINDOW_MS = 10 * MINUTE_MS;

/** A Toronto calendar date, formatted 'YYYY-MM-DD'. */
export type DateKey = string;
export type Instant = string | number | Date;

export interface PieceLike {
  chewed_at: Instant;
}

/**
 * How a piece was added. Only 'tap' pieces take part in short-gap stats: 'backfill'
 * (Add past pieces) and 'import' (CSV) pieces are spaced a minute apart on purpose.
 * A piece without a source counts as a tap.
 */
export type PieceSource = 'tap' | 'backfill' | 'import';
export const PIECE_SOURCES: readonly PieceSource[] = ['tap', 'backfill', 'import'];

export interface SourcedPiece extends PieceLike {
  source?: PieceSource | string | null;
  /** Gum flavour; null or missing for pieces from before flavours ("No flavour"). */
  flavor?: string | null;
}

export interface Summary {
  /** Today's Toronto calendar date. */
  date: DateKey;
  today_count: number;
  daily_limit: number;
  /** Pieces left before hitting the limit (never negative). */
  remaining: number;
  /** True once today's count is strictly above the limit. */
  over_limit: boolean;
  last_chewed_at: string | null;
  /** Mean pieces/day over the 7 full days before today (null if no tracked days). */
  avg_7d: number | null;
  /** Same, for the 7 days before that. */
  avg_prev_7d: number | null;
  /** N: a piece starting less than N minutes after the previous one is a short gap. */
  quick_repeat_minutes: number;
  /** Short gaps whose later piece is today (the gap from yesterday's last piece counts). */
  short_gaps_today: number;
  /** Shortest qualifying gap ending today, in ms (null with no qualifying gap). */
  shortest_gap_today_ms: number | null;
  /** Short gaps per day for the last 14 days, oldest first, ending with today. */
  short_gaps_14d: DayCount[];
  /**
   * When the N-minute mark after the last piece is reached, while it is still ahead
   * (ISO). Null when there are no pieces, the mark has passed, or the last piece was
   * backfilled/imported (a tap after it would not be a short gap).
   */
  quick_repeat_until: string | null;
  /** The flavours to choose from, in display order (gum.settings.flavors). */
  flavors: string[];
  /** The current flavour: what a POST /log without a flavor uses (last picked, else the first). */
  last_flavor: string;
  /** Today's pieces by flavour (see countByFlavor for the order). */
  today_by_flavor: FlavorCount[];
  /** The last 14 days, oldest first, ending with today; every day lists the same flavours. */
  flavors_14d: FlavorDay[];
  /** Per flavour: pieces per day and the average time until the next piece (see flavorStats). */
  flavor_stats: FlavorStats[];
}

// ---------------------------------------------------------------------------
// Instants
// ---------------------------------------------------------------------------

/** Epoch milliseconds for a Date, number or ISO string (NaN if invalid). */
export function toMs(t: Instant): number {
  if (t instanceof Date) return t.getTime();
  if (typeof t === 'number') return t;
  return Date.parse(t);
}

export function toIso(t: Instant): string {
  return new Date(toMs(t)).toISOString();
}

// ---------------------------------------------------------------------------
// Time-zone primitives (Intl-based, DST-safe)
// ---------------------------------------------------------------------------

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of an instant in a time zone. */
export function zonedParts(t: Instant, tz: string = TIME_ZONE): ZonedParts {
  const ms = toMs(t);
  if (!Number.isFinite(ms)) throw new RangeError('Invalid date');
  const out: Record<string, string> = {};
  for (const p of partsFormatter(tz).formatToParts(ms)) out[p.type] = p.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    // Some engines print midnight as "24" even with h23; normalise.
    hour: Number(out.hour) % 24,
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: WEEKDAYS[out.weekday] ?? 0,
  };
}

/** UTC offset of the zone at an instant, in minutes (Toronto: -300 EST, -240 EDT). */
export function offsetMinutes(t: Instant, tz: string = TIME_ZONE): number {
  const ms = toMs(t);
  const p = zonedParts(ms, tz);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((wallAsUtc - Math.floor(ms / 1000) * 1000) / MINUTE_MS);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Toronto calendar date of an instant, as 'YYYY-MM-DD'. */
export function dateKey(t: Instant, tz: string = TIME_ZONE): DateKey {
  const p = zonedParts(t, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

export function parseDateKey(key: DateKey): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) throw new RangeError(`Invalid date key: ${key}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new RangeError(`Invalid date key: ${key}`);
  }
  return { year, month, day };
}

/** Pure calendar arithmetic on date keys (no time zone involved). */
export function addDays(key: DateKey, n: number): DateKey {
  const { year, month, day } = parseDateKey(key);
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Whole calendar days from a to b (b - a). */
export function daysBetween(a: DateKey, b: DateKey): number {
  const pa = parseDateKey(a);
  const pb = parseDateKey(b);
  return Math.round((Date.UTC(pb.year, pb.month - 1, pb.day) - Date.UTC(pa.year, pa.month - 1, pa.day)) / DAY_MS);
}

/** Day of week (0 = Sunday) of a calendar date. */
export function weekdayOf(key: DateKey): number {
  const { year, month, day } = parseDateKey(key);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * Convert a wall-clock time in the zone to an instant (epoch ms).
 * DST handling matches Temporal's "compatible" disambiguation:
 *   - times that occur twice (fall back) resolve to the EARLIER instant
 *   - times that don't exist (spring forward gap) move FORWARD by the gap
 */
export function zonedTimeToUtc(
  key: DateKey,
  hour = 0,
  minute = 0,
  tz: string = TIME_ZONE,
  second = 0,
): number {
  const { year, month, day } = parseDateKey(key);
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const before = offsetMinutes(wall - DAY_MS, tz);
  const after = offsetMinutes(wall + DAY_MS, tz);
  const candA = wall - before * MINUTE_MS;
  const candB = wall - after * MINUTE_MS;
  const valid = (cand: number, off: number) => offsetMinutes(cand, tz) === off;
  const aOk = valid(candA, before);
  const bOk = valid(candB, after);
  if (aOk && bOk) return Math.min(candA, candB);
  if (aOk) return candA;
  if (bOk) return candB;
  // Nonexistent wall time (inside the spring-forward gap): shift forward.
  return candA;
}

/** Epoch ms of local midnight that starts the given Toronto day. */
export function startOfDay(key: DateKey, tz: string = TIME_ZONE): number {
  return zonedTimeToUtc(key, 0, 0, tz);
}

/** Half-open [start, end) epoch-ms range of a Toronto day (23h/24h/25h long). */
export function dayRange(key: DateKey, tz: string = TIME_ZONE): [number, number] {
  return [startOfDay(key, tz), startOfDay(addDays(key, 1), tz)];
}

/** Local hour (0-23) of an instant in the zone. */
export function hourOf(t: Instant, tz: string = TIME_ZONE): number {
  return zonedParts(t, tz).hour;
}

/**
 * Parse an instant sent by a client. Accepts ISO strings with an offset or Z
 * ("2026-12-10T14:05:00Z", "2026-12-10T09:05:00-05:00"), epoch milliseconds, and
 * offset-less wall times ("2026-12-10T09:05" / "2026-12-10 09:05:00") which are
 * read as Toronto local time. Returns NaN when unparseable.
 */
export function parseInstant(input: unknown, tz: string = TIME_ZONE): number {
  if (typeof input === 'number') return Number.isFinite(input) ? input : NaN;
  if (typeof input !== 'string') return NaN;
  const s = input.trim();
  const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(s);
  if (local) {
    try {
      const h = Number(local[2]);
      const m = Number(local[3]);
      const sec = local[4] ? Number(local[4]) : 0;
      if (h > 23 || m > 59 || sec > 59) return NaN;
      return zonedTimeToUtc(local[1], h, m, tz, sec);
    } catch {
      return NaN;
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return NaN;
  return Date.parse(s);
}

// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------

/** Piece counts keyed by Toronto date. */
export function countByDay(pieces: readonly PieceLike[], tz: string = TIME_ZONE): Map<DateKey, number> {
  const counts = new Map<DateKey, number>();
  for (const p of pieces) {
    const ms = toMs(p.chewed_at);
    if (!Number.isFinite(ms)) continue;
    const k = dateKey(ms, tz);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

export interface DayCount {
  date: DateKey;
  count: number;
}

/** `days` consecutive days ending at `endKey` (inclusive), oldest first; zero-filled. */
export function dailySeries(
  pieces: readonly PieceLike[],
  endKey: DateKey,
  days: number,
  tz: string = TIME_ZONE,
): DayCount[] {
  const counts = countByDay(pieces, tz);
  const out: DayCount[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(endKey, -i);
    out.push({ date, count: counts.get(date) ?? 0 });
  }
  return out;
}

/** Earliest chewed_at among pieces (epoch ms), or null. */
export function earliestMs(pieces: readonly PieceLike[]): number | null {
  let min: number | null = null;
  for (const p of pieces) {
    const ms = toMs(p.chewed_at);
    if (Number.isFinite(ms) && (min === null || ms < min)) min = ms;
  }
  return min;
}

/** Latest chewed_at among pieces (epoch ms), or null. */
export function latestMs(pieces: readonly PieceLike[]): number | null {
  let max: number | null = null;
  for (const p of pieces) {
    const ms = toMs(p.chewed_at);
    if (Number.isFinite(ms) && (max === null || ms > max)) max = ms;
  }
  return max;
}

/**
 * Mean pieces per day over the calendar days [fromKey, toKey] (inclusive).
 * Days before tracking began (before `firstKey`) are not counted, so a new
 * user's average isn't dragged down by days they weren't tracking. Days with
 * zero pieces after tracking began DO count (gaps are real zero days).
 * Returns null when no day in the window was tracked.
 */
export function averagePerDay(
  pieces: readonly PieceLike[],
  fromKey: DateKey,
  toKey: DateKey,
  firstKey: DateKey | null,
  tz: string = TIME_ZONE,
): number | null {
  if (firstKey === null) return null;
  const start = firstKey > fromKey ? firstKey : fromKey;
  if (start > toKey) return null;
  const days = daysBetween(start, toKey) + 1;
  const counts = countByDay(pieces, tz);
  let total = 0;
  for (let i = 0; i < days; i++) total += counts.get(addDays(start, i)) ?? 0;
  return total / days;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export interface SummaryInput {
  /** Pieces covering at least the last 15 Toronto days (older ones are ignored). */
  pieces: readonly SourcedPiece[];
  now: Instant;
  dailyLimit?: number | null;
  quickRepeatMinutes?: number | null;
  /** Earliest piece ever (may be older than `pieces`); defaults to min(pieces). */
  firstChewedAt?: Instant | null;
  /** Latest piece ever; defaults to max(pieces). */
  lastChewedAt?: Instant | null;
  /** gum.settings.flavors (defaults to Peppermint, Wintermint). */
  flavors?: readonly string[] | null;
  /** gum.settings.last_flavor. */
  lastFlavor?: string | null;
  tz?: string;
}

/** The summary returned by GET /summary and shown in the widget. */
export function computeSummary(input: SummaryInput): Summary {
  const tz = input.tz ?? TIME_ZONE;
  const today = dateKey(input.now, tz);
  const limit = clampLimit(input.dailyLimit ?? DEFAULT_DAILY_LIMIT);
  const todayCount = countByDay(input.pieces, tz).get(today) ?? 0;

  const firstMs = input.firstChewedAt != null ? toMs(input.firstChewedAt) : earliestMs(input.pieces);
  const lastMs = input.lastChewedAt != null ? toMs(input.lastChewedAt) : latestMs(input.pieces);
  const firstKey = firstMs !== null && Number.isFinite(firstMs) ? dateKey(firstMs, tz) : null;

  const avg7 = averagePerDay(input.pieces, addDays(today, -7), addDays(today, -1), firstKey, tz);
  const avgPrev = averagePerDay(input.pieces, addDays(today, -14), addDays(today, -8), firstKey, tz);
  const quick = clampQuickRepeat(input.quickRepeatMinutes ?? DEFAULT_QUICK_REPEAT_MINUTES);
  const gaps = shortGaps(input.pieces, quick, tz);
  const until = quickRepeatUntil(input.pieces, input.now, quick);
  const flavors = normaliseFlavors(input.flavors);
  const [todayStart, todayEnd] = dayRange(today, tz);
  const todayPieces = input.pieces.filter((p) => {
    const ms = toMs(p.chewed_at);
    return ms >= todayStart && ms < todayEnd;
  });

  return {
    date: today,
    today_count: todayCount,
    daily_limit: limit,
    remaining: Math.max(0, limit - todayCount),
    over_limit: todayCount > limit,
    last_chewed_at: lastMs !== null && Number.isFinite(lastMs) ? toIso(lastMs) : null,
    avg_7d: avg7 === null ? null : round2(avg7),
    avg_prev_7d: avgPrev === null ? null : round2(avgPrev),
    quick_repeat_minutes: quick,
    short_gaps_today: gaps.byDay.get(today) ?? 0,
    shortest_gap_today_ms: gaps.shortestByDay.get(today) ?? null,
    short_gaps_14d: shortGapSeries(gaps, today, SHORT_GAP_DAYS),
    quick_repeat_until: until === null ? null : toIso(until),
    flavors,
    last_flavor: currentFlavor(input.lastFlavor, flavors),
    today_by_flavor: countByFlavor(todayPieces, flavors),
    flavors_14d: dailyFlavorSeries(input.pieces, today, FLAVOR_DAYS, flavors, tz),
    flavor_stats: flavorStats({ pieces: input.pieces, gaps: gaps.gaps, today, firstKey, list: flavors, tz }),
  };
}

/** % change from previous to current (negative = cutting back). Null if not computable. */
export function percentChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

export interface DayGaps {
  count: number;
  /** Gaps between consecutive pieces within the day, in ms (chronological). */
  gaps: number[];
  avg_gap_ms: number | null;
  longest_gap_ms: number | null;
}

/**
 * Gaps between consecutive pieces chewed on one Toronto day. Gaps that span
 * midnight (yesterday's last piece → today's first) are not counted.
 */
export function gapsForDay(pieces: readonly PieceLike[], key: DateKey, tz: string = TIME_ZONE): DayGaps {
  const [start, end] = dayRange(key, tz);
  const times = pieces
    .map((p) => toMs(p.chewed_at))
    .filter((ms) => Number.isFinite(ms) && ms >= start && ms < end)
    .sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  return {
    count: times.length,
    gaps,
    avg_gap_ms: gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null,
    longest_gap_ms: gaps.length ? Math.max(...gaps) : null,
  };
}

/**
 * Pieces per local hour of day (index 0-23) over the last `days` Toronto days
 * including today. On the fall-back day the repeated 1 AM hour counts as hour 1.
 */
export function hourHistogram(
  pieces: readonly PieceLike[],
  now: Instant,
  days = 30,
  tz: string = TIME_ZONE,
): number[] {
  const today = dateKey(now, tz);
  const from = startOfDay(addDays(today, -(days - 1)), tz);
  const to = dayRange(today, tz)[1];
  const hist = new Array<number>(24).fill(0);
  for (const p of pieces) {
    const ms = toMs(p.chewed_at);
    if (!Number.isFinite(ms) || ms < from || ms >= to) continue;
    hist[hourOf(ms, tz)]++;
  }
  return hist;
}

/** The busiest hour (earliest on ties), or null when the histogram is empty. */
export function busiestHour(hist: readonly number[]): { hour: number; count: number } | null {
  let best = -1;
  let count = 0;
  hist.forEach((c, h) => {
    if (c > count) {
      count = c;
      best = h;
    }
  });
  return best < 0 ? null : { hour: best, count };
}

/** Days grouped newest-first, pieces within a day newest-first. */
export function groupByDay<T extends PieceLike>(
  pieces: readonly T[],
  tz: string = TIME_ZONE,
): { date: DateKey; items: T[] }[] {
  const sorted = [...pieces].sort((a, b) => toMs(b.chewed_at) - toMs(a.chewed_at));
  const groups: { date: DateKey; items: T[] }[] = [];
  for (const p of sorted) {
    const k = dateKey(p.chewed_at, tz);
    const last = groups[groups.length - 1];
    if (last && last.date === k) last.items.push(p);
    else groups.push({ date: k, items: [p] });
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Short gaps ("quick repeats")
//
// A short gap is when a piece starts less than N minutes after the previous piece,
// across midnight too. Gaps are always between chronologically consecutive pieces;
// a gap where either piece was backfilled or imported is ignored (neither short nor
// counted for "shortest gap"). Each gap belongs to the Toronto day of its later piece.
// Nothing is stored: everything is recomputed from chewed_at, so edits and deletes
// simply change the answer.
// ---------------------------------------------------------------------------

/** Days of short-gap counts returned by /summary and /widget. */
export const SHORT_GAP_DAYS = 14;

export function clampQuickRepeat(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_QUICK_REPEAT_MINUTES;
  return Math.min(QUICK_REPEAT_MAX, Math.max(QUICK_REPEAT_MIN, Math.round(n)));
}

/** True for pieces that take part in short-gap stats (taps, including legacy rows with no source). */
export function isTap(p: SourcedPiece): boolean {
  return p.source === undefined || p.source === null || p.source === 'tap';
}

export interface Gap<T> {
  /** The earlier piece. */
  from: T;
  /** The later piece. */
  to: T;
  ms: number;
  /** Toronto day of the later piece. */
  day: DateKey;
  short: boolean;
}

export interface ShortGapAnalysis<T> {
  quickRepeatMinutes: number;
  /** Qualifying gaps (both pieces are taps), oldest first. */
  gaps: Gap<T>[];
  /** For each piece followed by a short gap: that gap. */
  next: Map<T, Gap<T>>;
  /** Short gaps per day (of the later piece). */
  byDay: Map<DateKey, number>;
  /** Shortest qualifying gap per day (of the later piece), in ms. */
  shortestByDay: Map<DateKey, number>;
}

/**
 * Every gap between consecutive pieces, with the short ones flagged. Pieces with an
 * invalid chewed_at are skipped; ties keep their input order.
 */
export function shortGaps<T extends SourcedPiece>(
  pieces: readonly T[],
  quickRepeatMinutes: number = DEFAULT_QUICK_REPEAT_MINUTES,
  tz: string = TIME_ZONE,
): ShortGapAnalysis<T> {
  const quick = clampQuickRepeat(quickRepeatMinutes);
  const limitMs = quick * MINUTE_MS;
  const sorted = pieces
    .map((p, i) => ({ p, i, ms: toMs(p.chewed_at) }))
    .filter((x) => Number.isFinite(x.ms))
    .sort((a, b) => a.ms - b.ms || a.i - b.i);
  const out: ShortGapAnalysis<T> = { quickRepeatMinutes: quick, gaps: [], next: new Map(), byDay: new Map(), shortestByDay: new Map() };
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1];
    const b = sorted[k];
    if (!isTap(a.p) || !isTap(b.p)) continue;
    const ms = b.ms - a.ms;
    const day = dateKey(b.ms, tz);
    const gap: Gap<T> = { from: a.p, to: b.p, ms, day, short: ms < limitMs };
    out.gaps.push(gap);
    const best = out.shortestByDay.get(day);
    if (best === undefined || ms < best) out.shortestByDay.set(day, ms);
    if (gap.short) {
      out.next.set(a.p, gap);
      out.byDay.set(day, (out.byDay.get(day) ?? 0) + 1);
    }
  }
  return out;
}

/** Short gaps per day for `days` days ending at `endKey`, oldest first (zero-filled). */
export function shortGapSeries(analysis: Pick<ShortGapAnalysis<unknown>, 'byDay'>, endKey: DateKey, days: number): DayCount[] {
  const out: DayCount[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(endKey, -i);
    out.push({ date, count: analysis.byDay.get(date) ?? 0 });
  }
  return out;
}

/**
 * The N-minute mark after the latest piece (epoch ms) while it is still ahead of `now`,
 * else null. Null too when the latest piece was backfilled or imported, because a tap
 * after it would not make a short gap.
 */
export function quickRepeatUntil(
  pieces: readonly SourcedPiece[],
  now: Instant,
  quickRepeatMinutes: number = DEFAULT_QUICK_REPEAT_MINUTES,
): number | null {
  let latest: SourcedPiece | null = null;
  let latestMs = -Infinity;
  for (const p of pieces) {
    const ms = toMs(p.chewed_at);
    if (Number.isFinite(ms) && ms >= latestMs) {
      latest = p;
      latestMs = ms;
    }
  }
  if (!latest || !isTap(latest)) return null;
  const mark = latestMs + clampQuickRepeat(quickRepeatMinutes) * MINUTE_MS;
  return mark > toMs(now) ? mark : null;
}

/** "18:24" (mm:ss) for a countdown; minutes keep counting past 59 ("75:00"). */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

/** "+12m", "+45s", "+1h 05m": the gap to the next piece, for history rows. */
export function formatGap(ms: number): string {
  return `+${formatDuration(ms)}`;
}

/** "1 short gap" / "2 short gaps". */
export function shortGapsPhrase(n: number): string {
  return `${n} short gap${n === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------------------
// Flavours
//
// gum.settings.flavors is the list to pick from (Peppermint, Wintermint by default) and
// gum.settings.last_flavor the one picked last. A piece stores the flavour's name as it
// appears in the list; requests match it case-insensitively. Pieces from before flavours
// have none ("No flavour"). Counts list the flavours in a fixed order so every chart and
// message stacks them the same way: the list's order, then flavours no longer in the list
// (A to Z), then "No flavour" last.
// ---------------------------------------------------------------------------

export const DEFAULT_FLAVORS: readonly string[] = ['Peppermint', 'Wintermint'];
export const FLAVOR_MAX = 40;
/** At most this many flavours in the list (matches the database check). */
export const MAX_FLAVORS = 12;
/** Days of flavour counts returned by /summary and /widget. */
export const FLAVOR_DAYS = 14;
export const NO_FLAVOR = 'No flavour';

export interface FlavorCount {
  /** The flavour's name, or null for pieces without one. */
  flavor: string | null;
  count: number;
}

export interface FlavorDay {
  date: DateKey;
  /** All pieces that day. */
  count: number;
  by_flavor: FlavorCount[];
}

/** One flavour's figures in the summary (see flavorStats). */
export interface FlavorStats {
  /** The flavour's name, or null for pieces without one. */
  flavor: string | null;
  /** Pieces of this flavour per day over the same 7 full days as avg_7d (null when avg_7d is). */
  avg_7d: number | null;
  /** Mean time from a piece of this flavour to the next piece, today, in ms (null with none yet). */
  next_gap_today_ms: number | null;
  /** How many gaps that mean is over. */
  next_gaps_today: number;
  /** The same over the last 14 days, today included. */
  next_gap_14d_ms: number | null;
  next_gaps_14d: number;
}

const flavorKey = (s: string) => s.trim().toLocaleLowerCase('en-US');

/** A clean flavour list: trimmed, no blanks or case-insensitive repeats; the defaults if empty. */
export function normaliseFlavors(list: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(list)) {
    for (const v of list) {
      if (typeof v !== 'string') continue;
      const name = v.trim();
      if (!name || [...name].length > FLAVOR_MAX || seen.has(flavorKey(name))) continue;
      seen.add(flavorKey(name));
      out.push(name);
      if (out.length === MAX_FLAVORS) break;
    }
  }
  return out.length ? out : [...DEFAULT_FLAVORS];
}

/** The name in `list` that `input` matches, ignoring case and surrounding spaces; else null. */
export function matchFlavor(input: unknown, list: readonly string[]): string | null {
  if (typeof input !== 'string' || !input.trim()) return null;
  const k = flavorKey(input);
  return list.find((f) => flavorKey(f) === k) ?? null;
}

/** The flavour to use when none is given: the last one picked if it is still listed, else the first. */
export function currentFlavor(lastFlavor: string | null | undefined, list: readonly string[]): string {
  const flavors = list.length ? list : DEFAULT_FLAVORS;
  return matchFlavor(lastFlavor, flavors) ?? flavors[0];
}

/** "Peppermint" → "Peppermint"; null/blank → "No flavour". */
export function flavorLabel(flavor: string | null | undefined): string {
  return flavor && flavor.trim() ? flavor : NO_FLAVOR;
}

/**
 * Short badge text for each flavour in the list: its first letter ("P", "W"), or more letters
 * when two flavours start the same way ("Pe", "Pi").
 */
export function flavorBadges(list: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const letters = (s: string) => [...s.replace(/[^\p{L}\p{N}]/gu, '')];
  for (const f of list) {
    const mine = letters(f);
    let n = 1;
    while (
      n < mine.length &&
      list.some((o) => o !== f && letters(o).slice(0, n).join('').toLowerCase() === mine.slice(0, n).join('').toLowerCase())
    ) {
      n++;
    }
    const raw = mine.slice(0, n).join('') || '?';
    out.set(f, raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase());
  }
  return out;
}

/** Flavours present in `pieces`, in display order: the list, others A to Z, then null. */
export function flavorKeys(pieces: readonly SourcedPiece[], list: readonly string[]): (string | null)[] {
  const listed = new Set(list);
  const others = new Set<string>();
  let none = false;
  for (const p of pieces) {
    if (p.flavor === null || p.flavor === undefined || p.flavor === '') none = true;
    else if (!listed.has(p.flavor)) others.add(p.flavor);
  }
  return [...list, ...[...others].sort((a, b) => a.localeCompare(b)), ...(none ? [null] : [])];
}

/**
 * Pieces per flavour. Listed flavours always appear (0 included); flavours no longer in the
 * list and "No flavour" (null) appear only when some piece has them. Pass `keys` to fix the
 * set of flavours (zero-filled), e.g. the same columns for every day of a chart.
 */
export function countByFlavor(
  pieces: readonly SourcedPiece[],
  list: readonly string[],
  keys: readonly (string | null)[] = flavorKeys(pieces, list),
): FlavorCount[] {
  const counts = new Map<string | null, number>(keys.map((k) => [k, 0]));
  for (const p of pieces) {
    const k = p.flavor === undefined || p.flavor === '' ? null : p.flavor;
    if (counts.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return keys.map((flavor) => ({ flavor, count: counts.get(flavor) ?? 0 }));
}

/** A piece's flavour as a key: null for none (null, missing or ''). */
const flavorOf = (p: SourcedPiece): string | null => (p.flavor === null || p.flavor === undefined || p.flavor === '' ? null : p.flavor);

export interface FlavorStatsInput {
  pieces: readonly SourcedPiece[];
  /** The gaps from shortGaps(pieces): tapped pieces only. */
  gaps: readonly Gap<SourcedPiece>[];
  /** Today's Toronto date. */
  today: DateKey;
  /** Toronto date of the first piece ever (days before it don't count towards averages). */
  firstKey: DateKey | null;
  list: readonly string[];
  tz?: string;
}

/**
 * Per flavour: pieces per day (the same window as avg_7d, so the flavours add up to it) and the
 * average time until the next piece, for today and the last 14 days. A gap belongs to the
 * flavour of the piece it starts from, whatever the next piece is. Only gaps between two tapped
 * pieces count (backfilled times are rough, as for short gaps), and only gaps that start and
 * end on the same Toronto day: the overnight gap after the day's last piece is sleep, not chewing.
 * Listed flavours always appear; others and "No flavour" (null) only when they have figures.
 */
export function flavorStats(input: FlavorStatsInput): FlavorStats[] {
  const tz = input.tz ?? TIME_ZONE;
  const { today, firstKey, list } = input;

  // Pieces per day: the 7 full days before today, from the first tracked day on.
  const fromKey = addDays(today, -7);
  const toKey = addDays(today, -1);
  const start = firstKey === null ? null : firstKey > fromKey ? firstKey : fromKey;
  const days = start === null || start > toKey ? 0 : daysBetween(start, toKey) + 1;
  const avgPieces: SourcedPiece[] = [];
  if (days > 0 && start !== null) {
    const from = startOfDay(start, tz);
    const to = dayRange(toKey, tz)[1];
    for (const p of input.pieces) {
      const ms = toMs(p.chewed_at);
      if (Number.isFinite(ms) && ms >= from && ms < to) avgPieces.push(p);
    }
  }

  // Time until the next piece: same-day gaps whose later piece is in the last 14 days.
  const gapFrom = addDays(today, -(FLAVOR_DAYS - 1));
  const gaps = input.gaps.filter((g) => g.day >= gapFrom && g.day <= today && dateKey(toMs(g.from.chewed_at), tz) === g.day);

  const keys = flavorKeys([...avgPieces, ...gaps.map((g) => g.from)], list);
  const perDay = new Map<string | null, number>(keys.map((k) => [k, 0]));
  for (const p of avgPieces) perDay.set(flavorOf(p), (perDay.get(flavorOf(p)) ?? 0) + 1);
  const sums = (onlyToday: boolean) => {
    const out = new Map<string | null, { total: number; n: number }>();
    for (const g of gaps) {
      if (onlyToday && g.day !== today) continue;
      const k = flavorOf(g.from);
      const acc = out.get(k) ?? { total: 0, n: 0 };
      acc.total += g.ms;
      acc.n += 1;
      out.set(k, acc);
    }
    return out;
  };
  const todaySums = sums(true);
  const allSums = sums(false);
  const mean = (acc: { total: number; n: number } | undefined) => (acc && acc.n ? Math.round(acc.total / acc.n) : null);

  return keys.map((flavor) => ({
    flavor,
    avg_7d: days > 0 ? round2((perDay.get(flavor) ?? 0) / days) : null,
    next_gap_today_ms: mean(todaySums.get(flavor)),
    next_gaps_today: todaySums.get(flavor)?.n ?? 0,
    next_gap_14d_ms: mean(allSums.get(flavor)),
    next_gaps_14d: allSums.get(flavor)?.n ?? 0,
  }));
}

/** `days` Toronto days ending at `endKey`, oldest first, each with the same flavours (zero-filled). */
export function dailyFlavorSeries(
  pieces: readonly SourcedPiece[],
  endKey: DateKey,
  days: number,
  list: readonly string[],
  tz: string = TIME_ZONE,
): FlavorDay[] {
  const from = startOfDay(addDays(endKey, -(days - 1)), tz);
  const to = dayRange(endKey, tz)[1];
  const byDay = new Map<DateKey, SourcedPiece[]>();
  const inWindow: SourcedPiece[] = [];
  for (const p of pieces) {
    const ms = toMs(p.chewed_at);
    if (!Number.isFinite(ms) || ms < from || ms >= to) continue;
    inWindow.push(p);
    const k = dateKey(ms, tz);
    const arr = byDay.get(k);
    if (arr) arr.push(p);
    else byDay.set(k, [p]);
  }
  const keys = flavorKeys(inWindow, list);
  const out: FlavorDay[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(endKey, -i);
    const dayPieces = byDay.get(date) ?? [];
    out.push({ date, count: dayPieces.length, by_flavor: countByFlavor(dayPieces, list, keys) });
  }
  return out;
}

/**
 * The flavour parts of a day's summary: ["4 Peppermint", "2 Wintermint", "1 no flavour"].
 * Empty when no piece that day has a flavour, so days from before flavours read as before.
 */
export function flavorParts(counts: readonly FlavorCount[]): string[] {
  if (!counts.some((c) => c.flavor !== null && c.count > 0)) return [];
  return counts.filter((c) => c.count > 0).map((c) => `${c.count} ${c.flavor ?? 'no flavour'}`);
}

/**
 * Resolve the flavour of a POST /log: a name from the list (any case), or, when none is
 * given, the current flavour. Anything else is a 400 that lists the choices.
 */
export function resolveFlavor(
  input: string | null | undefined,
  list: readonly string[],
  lastFlavor?: string | null,
): ValidationResult<string> {
  const flavors = list.length ? list : DEFAULT_FLAVORS;
  if (input === null || input === undefined || !input.trim()) return { ok: true, value: currentFlavor(lastFlavor, flavors) };
  const match = matchFlavor(input, flavors);
  if (match) return { ok: true, value: match };
  return {
    ok: false,
    error: 'invalid_flavor',
    field: 'flavor',
    message: `Unknown flavour "${input.trim()}". Use one of: ${flavors.join(', ')}.`,
  };
}

// ---------------------------------------------------------------------------
// Input validation (shared by POST /log and the dashboard's forms)
// ---------------------------------------------------------------------------

export function clampLimit(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_DAILY_LIMIT;
  return Math.min(LIMIT_MAX, Math.max(LIMIT_MIN, Math.round(n)));
}

/**
 * Times for `count` pieces logged together: the first at `baseMs`, each next
 * one a minute EARLIER, so a batch never lands in the future.
 */
export function staggeredTimes(baseMs: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => baseMs - i * MINUTE_MS);
}

export interface LogInput {
  note: string | null;
  chewedAtMs: number;
  count: number;
  /** The flavour as sent (trimmed), or null when none was given; see resolveFlavor. */
  flavor: string | null;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; message: string; field?: string };

/** Normalise a note: trims, collapses empty to null. Does not enforce length. */
export function normaliseNote(note: unknown): string | null {
  if (typeof note !== 'string') return null;
  const t = note.trim();
  return t.length ? t : null;
}

/** Validate the POST /log body: { note?, chewed_at?, count?, flavor? } (all optional). */
export function validateLogInput(body: unknown, nowMs: number, tz: string = TIME_ZONE): ValidationResult<LogInput> {
  if (body === null || body === undefined) body = {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid_body', message: 'Body must be a JSON object like {"note": "after lunch"}.' };
  }
  const b = body as Record<string, unknown>;

  // note
  let note: string | null = null;
  if (b.note !== undefined && b.note !== null) {
    if (typeof b.note !== 'string') {
      return { ok: false, error: 'invalid_note', field: 'note', message: 'note must be text.' };
    }
    note = normaliseNote(b.note);
    if (note && [...note].length > NOTE_MAX) {
      return { ok: false, error: 'invalid_note', field: 'note', message: `note must be ${NOTE_MAX} characters or fewer.` };
    }
  }

  // chewed_at
  let chewedAtMs = nowMs;
  if (b.chewed_at !== undefined && b.chewed_at !== null && b.chewed_at !== '') {
    chewedAtMs = parseInstant(b.chewed_at, tz);
    if (!Number.isFinite(chewedAtMs)) {
      return {
        ok: false,
        error: 'invalid_chewed_at',
        field: 'chewed_at',
        message: 'chewed_at must be an ISO 8601 time, e.g. "2026-12-10T14:05:00-05:00".',
      };
    }
    if (chewedAtMs > nowMs + MAX_FUTURE_MS) {
      return { ok: false, error: 'future_chewed_at', field: 'chewed_at', message: 'chewed_at is in the future. Pieces can only be logged for now or earlier.' };
    }
    if (chewedAtMs < Date.UTC(2000, 0, 1)) {
      return { ok: false, error: 'invalid_chewed_at', field: 'chewed_at', message: 'chewed_at is too far in the past.' };
    }
  }

  // count
  let count = 1;
  if (b.count !== undefined && b.count !== null && b.count !== '') {
    const n = typeof b.count === 'string' && /^\s*\d+\s*$/.test(b.count) ? Number(b.count) : b.count;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_COUNT) {
      return { ok: false, error: 'invalid_count', field: 'count', message: `count must be a whole number from 1 to ${MAX_COUNT}.` };
    }
    count = n;
  }

  // flavor: checked against the flavour list by resolveFlavor, which needs the settings.
  let flavor: string | null = null;
  if (b.flavor !== undefined && b.flavor !== null) {
    if (typeof b.flavor !== 'string') {
      return { ok: false, error: 'invalid_flavor', field: 'flavor', message: 'flavor must be text, e.g. {"flavor": "Peppermint"}.' };
    }
    flavor = b.flavor.trim() || null;
    if (flavor && [...flavor].length > FLAVOR_MAX) {
      return { ok: false, error: 'invalid_flavor', field: 'flavor', message: `flavor must be ${FLAVOR_MAX} characters or fewer.` };
    }
  }

  return { ok: true, value: { note, chewedAtMs, count, flavor } };
}

// ---------------------------------------------------------------------------
// Formatting (plain English, used in API messages and the UI)
// ---------------------------------------------------------------------------

/** "45s", "12m", "1h 05m", "2d 3h". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const totalMin = Math.floor(ms / MINUTE_MS);
  if (totalMin < 1) return `${Math.floor(ms / 1000)}s`;
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  if (h < 24) return `${h}h ${pad(totalMin % 60)}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const clockCache = new Map<string, Intl.DateTimeFormat>();
/** "2:05 PM" in the zone. */
export function formatClock(t: Instant, tz: string = TIME_ZONE): string {
  let f = clockCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
    clockCache.set(tz, f);
  }
  return f.format(toMs(t));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Tue, Dec 9". */
export function formatDayShort(key: DateKey): string {
  const { month, day } = parseDateKey(key);
  return `${DAY_NAMES[weekdayOf(key)]}, ${MONTHS[month - 1]} ${day}`;
}

/** "Today", "Yesterday", or "Tue, Dec 9". */
export function formatDayLabel(key: DateKey, todayKey: DateKey): string {
  if (key === todayKey) return 'Today';
  if (key === addDays(todayKey, -1)) return 'Yesterday';
  return formatDayShort(key);
}

/** 0 → "12 AM", 13 → "1 PM". */
export function hourLabel(h: number): string {
  const hh = ((h % 24) + 24) % 24;
  const suffix = hh < 12 ? 'AM' : 'PM';
  return `${hh % 12 === 0 ? 12 : hh % 12} ${suffix}`;
}

/** "3 today (5 left)" or "10 today (2 over your limit of 8)". */
export function todayPhrase(s: Pick<Summary, 'today_count' | 'daily_limit' | 'remaining' | 'over_limit'>): string {
  if (s.over_limit) {
    return `${s.today_count} today (${s.today_count - s.daily_limit} over your limit of ${s.daily_limit})`;
  }
  return `${s.today_count} today (${s.remaining} left)`;
}

/** Sentence for the hour-of-day strip. */
export function busiestHourSentence(hist: readonly number[], days = 30): string {
  const b = busiestHour(hist);
  if (!b) return `No pieces in the last ${days} days.`;
  const ties = hist.filter((c) => c === b.count).length;
  const range = `${hourLabel(b.hour)}–${hourLabel(b.hour + 1)}`;
  const pieces = `${b.count} piece${b.count === 1 ? '' : 's'}`;
  return ties > 1
    ? `Your busiest hour is ${range} (tied, ${pieces} each over the last ${days} days).`
    : `Your busiest hour is ${range}: ${pieces} over the last ${days} days.`;
}

// ---------------------------------------------------------------------------
// Widget (GET /widget): everything the large widget shows, in one payload
// ---------------------------------------------------------------------------

/** Days of bars in the 14-day chart. */
export const WIDGET_DAYS = 14;
/** Days of history behind the hour-of-day strip. */
export const WIDGET_HOUR_DAYS = 30;
/** Most recent pieces returned. */
export const WIDGET_RECENT = 5;

export interface RecentPiece {
  chewed_at: string;
  /** "2:05 PM", Toronto time. */
  time: string;
  /** "Today", "Yesterday" or "Tue, Dec 9". */
  day: string;
  note: string | null;
  flavor: string | null;
}

export interface WidgetData extends Summary {
  /** The last 14 Toronto days, oldest first, ending with today (zero-filled). */
  days: DayCount[];
  /** Pieces per Toronto hour of day (index 0-23) over the last 30 days, today included. */
  hours: number[];
  /** How many days `hours` covers (30). */
  hours_days: number;
  /** The most recent pieces, newest first (at most 5, any age). */
  recent: RecentPiece[];
}

export interface WidgetInput extends SummaryInput {
  /** Pieces covering at least the last 30 Toronto days (older ones are ignored). */
  pieces: readonly SourcedPiece[];
  /** The most recent pieces with their notes, newest first. */
  recent: readonly { chewed_at: Instant; note: string | null; flavor?: string | null }[];
}

/** The GET /widget payload: the summary plus the 14-day series, hour histogram and recent pieces. */
export function computeWidget(input: WidgetInput): WidgetData {
  const tz = input.tz ?? TIME_ZONE;
  const newest = input.recent[0]?.chewed_at ?? null;
  const summary = computeSummary({ ...input, lastChewedAt: input.lastChewedAt ?? newest });
  return {
    ...summary,
    days: dailySeries(input.pieces, summary.date, WIDGET_DAYS, tz),
    hours: hourHistogram(input.pieces, input.now, WIDGET_HOUR_DAYS, tz),
    hours_days: WIDGET_HOUR_DAYS,
    recent: input.recent.slice(0, WIDGET_RECENT).map((p) => ({
      chewed_at: toIso(p.chewed_at),
      time: formatClock(p.chewed_at, tz),
      day: formatDayLabel(dateKey(p.chewed_at, tz), summary.date),
      note: p.note,
      flavor: p.flavor ?? null,
    })),
  };
}
