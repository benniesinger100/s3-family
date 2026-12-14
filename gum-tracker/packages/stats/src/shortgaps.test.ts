import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUICK_REPEAT_MINUTES,
  MINUTE_MS,
  QUICK_REPEAT_MAX,
  QUICK_REPEAT_MIN,
  clampQuickRepeat,
  computeSummary,
  computeWidget,
  formatCountdown,
  formatGap,
  isTap,
  quickRepeatUntil,
  shortGapSeries,
  shortGaps,
  shortGapsPhrase,
  zonedTimeToUtc,
  type SourcedPiece,
} from './stats';

/** Toronto wall time → ISO. */
const T = (day: string, h: number, m: number, s = 0) => new Date(zonedTimeToUtc(day, h, m, undefined, s)).toISOString();
const tap = (iso: string, id = iso): SourcedPiece & { id: string } => ({ id, chewed_at: iso, source: 'tap' });
const back = (iso: string, id = iso): SourcedPiece & { id: string } => ({ id, chewed_at: iso, source: 'backfill' });
const imp = (iso: string, id = iso): SourcedPiece & { id: string } => ({ id, chewed_at: iso, source: 'import' });
const D = '2026-12-10';

describe('shortGaps: the basic rule', () => {
  it('flags a piece followed by another less than N minutes later', () => {
    const a = tap(T(D, 9, 0));
    const b = tap(T(D, 9, 12));
    const c = tap(T(D, 10, 0));
    const r = shortGaps([c, a, b], 30); // input order doesn't matter
    expect(r.gaps.map((g) => g.ms / MINUTE_MS)).toEqual([12, 48]);
    expect(r.next.get(a)?.ms).toBe(12 * MINUTE_MS);
    expect(r.next.get(a)?.to).toBe(b);
    expect(r.next.has(b)).toBe(false); // 48 min later is not short
    expect(r.next.has(c)).toBe(false); // the latest piece has no next piece
    expect(r.byDay.get(D)).toBe(1);
    expect(r.shortestByDay.get(D)).toBe(12 * MINUTE_MS);
  });

  it('is strictly "less than N": exactly N minutes is not short, N minutes minus a second is', () => {
    const r1 = shortGaps([tap(T(D, 9, 0)), tap(T(D, 9, 30))], 30);
    expect(r1.byDay.get(D)).toBeUndefined();
    const r2 = shortGaps([tap(T(D, 9, 0)), tap(T(D, 9, 29, 59))], 30);
    expect(r2.byDay.get(D)).toBe(1);
  });

  it('counts each short gap once, so a run of three quick pieces is two short gaps', () => {
    const ps = [tap(T(D, 9, 0)), tap(T(D, 9, 10)), tap(T(D, 9, 20))];
    const r = shortGaps(ps, 30);
    expect(r.byDay.get(D)).toBe(2);
    expect(r.next.has(ps[0])).toBe(true);
    expect(r.next.has(ps[1])).toBe(true);
    expect(r.next.has(ps[2])).toBe(false);
  });

  it('treats two pieces at the same instant as a zero-length short gap', () => {
    const r = shortGaps([tap(T(D, 9, 0), 'a'), tap(T(D, 9, 0), 'b')], 30);
    expect(r.byDay.get(D)).toBe(1);
    expect(r.shortestByDay.get(D)).toBe(0);
  });

  it('uses N from the settings', () => {
    const ps = [tap(T(D, 9, 0)), tap(T(D, 9, 40))];
    expect(shortGaps(ps, 30).byDay.get(D)).toBeUndefined();
    expect(shortGaps(ps, 45).byDay.get(D)).toBe(1);
    expect(shortGaps(ps, 45).quickRepeatMinutes).toBe(45);
  });

  it('ignores invalid timestamps and copes with no or one piece', () => {
    expect(shortGaps([], 30).gaps).toEqual([]);
    expect(shortGaps([tap(T(D, 9, 0))], 30).gaps).toEqual([]);
    const r = shortGaps([tap(T(D, 9, 0)), { chewed_at: 'nope', source: 'tap' }, tap(T(D, 9, 5))], 30);
    expect(r.gaps).toHaveLength(1);
  });

  it('treats a piece with no source (older rows, older clients) as a tap', () => {
    expect(isTap({ chewed_at: 0 })).toBe(true);
    expect(isTap({ chewed_at: 0, source: null })).toBe(true);
    expect(isTap({ chewed_at: 0, source: 'backfill' })).toBe(false);
    const r = shortGaps([{ chewed_at: T(D, 9, 0) }, { chewed_at: T(D, 9, 5) }], 30);
    expect(r.byDay.get(D)).toBe(1);
  });
});

describe('shortGaps: midnight and DST', () => {
  it('counts a gap across midnight on the day of the later piece', () => {
    const late = tap(T('2026-12-09', 23, 50));
    const early = tap(T(D, 0, 5));
    const r = shortGaps([late, early], 30);
    expect(r.byDay.get('2026-12-09')).toBeUndefined();
    expect(r.byDay.get(D)).toBe(1);
    expect(r.next.get(late)?.ms).toBe(15 * MINUTE_MS);
    expect(r.next.get(late)?.day).toBe(D);
    expect(r.shortestByDay.get(D)).toBe(15 * MINUTE_MS);
  });

  it('measures real elapsed time on the spring-forward day (01:50 EST → 03:10 EDT is 20 min)', () => {
    const a = tap(T('2026-03-08', 1, 50));
    const b = tap(T('2026-03-08', 3, 10));
    expect(Date.parse(b.chewed_at as string) - Date.parse(a.chewed_at as string)).toBe(20 * MINUTE_MS);
    const r = shortGaps([a, b], 30);
    expect(r.byDay.get('2026-03-08')).toBe(1);
    expect(r.next.get(a)?.ms).toBe(20 * MINUTE_MS);
  });

  it('measures real elapsed time on the fall-back day (01:50 EDT → 01:10 EST is 20 min)', () => {
    const a = tap('2026-11-01T05:50:00Z'); // 01:50 EDT
    const b = tap('2026-11-01T06:10:00Z'); // 01:10 EST, an earlier wall time but 20 min later
    const r = shortGaps([b, a], 30);
    expect(r.byDay.get('2026-11-01')).toBe(1);
    expect(r.next.get(a)?.ms).toBe(20 * MINUTE_MS);
    // A 50-minute wall-clock difference across the repeated hour is really 110 minutes.
    const c = tap('2026-11-01T05:10:00Z'); // 01:10 EDT
    const d = tap('2026-11-01T07:00:00Z'); // 02:00 EST
    expect(shortGaps([c, d], 60).byDay.get('2026-11-01')).toBeUndefined();
  });

  it('assigns a gap across midnight on a DST day to the later Toronto day', () => {
    const a = tap(T('2026-03-07', 23, 55));
    const b = tap(T('2026-03-08', 0, 10));
    expect(shortGaps([a, b], 30).byDay.get('2026-03-08')).toBe(1);
  });
});

describe('shortGaps: backfill and import exclusions', () => {
  it('ignores a gap where either piece was added via Add past pieces', () => {
    const ps = [tap(T(D, 9, 0)), back(T(D, 9, 1)), back(T(D, 9, 2)), tap(T(D, 9, 10))];
    const r = shortGaps(ps, 30);
    expect(r.gaps).toEqual([]); // tap→back, back→back and back→tap are all ignored
    expect(r.byDay.get(D)).toBeUndefined();
    expect(r.shortestByDay.get(D)).toBeUndefined();
    expect(r.next.size).toBe(0);
  });

  it('ignores gaps that involve imported pieces', () => {
    const ps = [imp(T(D, 8, 0)), imp(T(D, 8, 1)), tap(T(D, 8, 5)), tap(T(D, 8, 20))];
    const r = shortGaps(ps, 30);
    expect(r.gaps.map((g) => g.ms / MINUTE_MS)).toEqual([15]);
    expect(r.byDay.get(D)).toBe(1);
    expect(r.shortestByDay.get(D)).toBe(15 * MINUTE_MS); // not the 1- or 4-minute gaps
  });

  it('keeps gaps consecutive: a backfill piece between two taps breaks the pair', () => {
    const r = shortGaps([tap(T(D, 9, 0)), back(T(D, 9, 5)), tap(T(D, 9, 10))], 30);
    expect(r.byDay.get(D)).toBeUndefined();
  });

  it('a 10-piece backfill batch (1 minute apart) adds no short gaps', () => {
    const batch = Array.from({ length: 10 }, (_, i) => back(new Date(Date.parse(T(D, 15, 0)) - i * MINUTE_MS).toISOString()));
    const r = shortGaps([tap(T(D, 11, 0)), ...batch, tap(T(D, 18, 0))], 30);
    expect(r.byDay.get(D)).toBeUndefined();
  });
});

describe('shortGaps: edits and deletes recalculate', () => {
  it('moving a piece later turns a short gap into a normal one, and back', () => {
    const a = tap(T(D, 9, 0), 'a');
    const b = tap(T(D, 9, 10), 'b');
    expect(shortGaps([a, b], 30).byDay.get(D)).toBe(1);
    const edited = { ...b, chewed_at: T(D, 9, 45) };
    expect(shortGaps([a, edited], 30).byDay.get(D)).toBeUndefined();
    const editedBack = { ...edited, chewed_at: T(D, 9, 29) };
    expect(shortGaps([a, editedBack], 30).byDay.get(D)).toBe(1);
  });

  it('deleting the middle piece joins its neighbours into one gap', () => {
    const a = tap(T(D, 9, 0), 'a');
    const b = tap(T(D, 9, 20), 'b');
    const c = tap(T(D, 9, 40), 'c');
    expect(shortGaps([a, b, c], 30).byDay.get(D)).toBe(2);
    const r = shortGaps([a, c], 30);
    expect(r.byDay.get(D)).toBeUndefined(); // 40 min apart now
    expect(r.shortestByDay.get(D)).toBe(40 * MINUTE_MS);
  });

  it('editing a piece across midnight moves its gap to the other day', () => {
    const a = tap(T('2026-12-09', 23, 40), 'a');
    const b = tap(T('2026-12-09', 23, 55), 'b');
    expect(shortGaps([a, b], 30).byDay.get('2026-12-09')).toBe(1);
    const moved = { ...b, chewed_at: T(D, 0, 5) };
    const r = shortGaps([a, moved], 30);
    expect(r.byDay.get('2026-12-09')).toBeUndefined();
    expect(r.byDay.get(D)).toBe(1);
  });

  it('reordering by an edit re-pairs pieces', () => {
    const a = tap(T(D, 9, 0), 'a');
    const b = tap(T(D, 12, 0), 'b');
    const c = tap(T(D, 15, 0), 'c');
    expect(shortGaps([a, b, c], 30).byDay.get(D)).toBeUndefined();
    const r = shortGaps([a, { ...c, chewed_at: T(D, 12, 10) }, b], 30);
    expect(r.byDay.get(D)).toBe(1);
    expect(r.next.get(b)?.ms).toBe(10 * MINUTE_MS);
  });
});

describe('shortGapSeries', () => {
  it('is zero-filled, oldest first, and ends at the given day', () => {
    const r = shortGaps([tap(T('2026-12-08', 9, 0)), tap(T('2026-12-08', 9, 5)), tap(T(D, 9, 0)), tap(T(D, 9, 5)), tap(T(D, 9, 6))], 30);
    expect(shortGapSeries(r, D, 4)).toEqual([
      { date: '2026-12-07', count: 0 },
      { date: '2026-12-08', count: 1 },
      { date: '2026-12-09', count: 0 },
      { date: D, count: 2 },
    ]);
  });
});

describe('quickRepeatUntil (the red-button countdown)', () => {
  const last = T(D, 14, 0);
  const at = (m: number) => Date.parse(last) + m * MINUTE_MS;

  it('is the N-minute mark while it is still ahead', () => {
    expect(quickRepeatUntil([tap(last)], at(11.6), 30)).toBe(at(30));
    expect(formatCountdown(at(30) - at(11.6))).toBe('18:24');
  });

  it('is null at and after the mark, and with no pieces', () => {
    expect(quickRepeatUntil([tap(last)], at(30), 30)).toBeNull();
    expect(quickRepeatUntil([tap(last)], at(45), 30)).toBeNull();
    expect(quickRepeatUntil([], at(0), 30)).toBeNull();
  });

  it('follows the latest piece by chewed_at, whatever the input order', () => {
    expect(quickRepeatUntil([tap(last), tap(T(D, 9, 0))], at(5), 30)).toBe(at(30));
  });

  it('is null when the latest piece was backfilled or imported', () => {
    expect(quickRepeatUntil([tap(T(D, 13, 55)), back(last)], at(1), 30)).toBeNull();
    expect(quickRepeatUntil([imp(last)], at(1), 30)).toBeNull();
  });

  it('uses N, clamped to the allowed range', () => {
    expect(quickRepeatUntil([tap(last)], at(1), 45)).toBe(at(45));
    expect(quickRepeatUntil([tap(last)], at(1), 1)).toBe(at(QUICK_REPEAT_MIN));
  });

  it('runs across midnight', () => {
    const p = tap(T('2026-12-09', 23, 50));
    expect(quickRepeatUntil([p], Date.parse(T(D, 0, 5)), 30)).toBe(Date.parse(T(D, 0, 20)));
  });
});

describe('computeSummary short-gap fields', () => {
  const now = Date.parse(T(D, 14, 11, 36));
  const pieces = [
    tap(T('2026-12-09', 23, 50)),
    tap(T(D, 0, 10)), // 20 min after yesterday's last: short, counts today
    tap(T(D, 9, 0)),
    back(T(D, 9, 1)),
    tap(T(D, 12, 0)),
    tap(T(D, 12, 25)), // short
    tap(T(D, 14, 0)),
  ];

  it('adds N, today\'s short gaps, shortest gap, the 14-day series and the countdown mark', () => {
    const s = computeSummary({ pieces, now, quickRepeatMinutes: 30 });
    expect(s.quick_repeat_minutes).toBe(30);
    expect(s.short_gaps_today).toBe(2);
    expect(s.shortest_gap_today_ms).toBe(20 * MINUTE_MS);
    expect(s.short_gaps_14d).toHaveLength(14);
    expect(s.short_gaps_14d[13]).toEqual({ date: D, count: 2 });
    expect(s.short_gaps_14d[12]).toEqual({ date: '2026-12-09', count: 0 });
    expect(s.quick_repeat_until).toBe(T(D, 14, 30));
  });

  it('defaults N to 30 and has no shortest gap with fewer than 2 qualifying pieces', () => {
    const s = computeSummary({ pieces: [tap(T(D, 9, 0)), back(T(D, 9, 1))], now });
    expect(s.quick_repeat_minutes).toBe(DEFAULT_QUICK_REPEAT_MINUTES);
    expect(s.short_gaps_today).toBe(0);
    expect(s.shortest_gap_today_ms).toBeNull();
    expect(s.quick_repeat_until).toBeNull();
  });

  it('computeWidget carries the same fields', () => {
    const w = computeWidget({ pieces, now, quickRepeatMinutes: 30, recent: [] });
    expect(w.short_gaps_today).toBe(2);
    expect(w.short_gaps_14d[13].count).toBe(2);
    expect(w.quick_repeat_until).toBe(T(D, 14, 30));
  });
});

describe('formatting', () => {
  it('formats countdowns, gaps and phrases', () => {
    expect(formatCountdown(18 * MINUTE_MS + 24_000)).toBe('18:24');
    expect(formatCountdown(500)).toBe('00:01'); // rounds up so it never shows 00:00 early
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(75 * MINUTE_MS)).toBe('75:00');
    expect(formatGap(12 * MINUTE_MS)).toBe('+12m');
    expect(formatGap(45_000)).toBe('+45s');
    expect(shortGapsPhrase(1)).toBe('1 short gap');
    expect(shortGapsPhrase(2)).toBe('2 short gaps');
  });

  it('clamps N', () => {
    expect(clampQuickRepeat(0)).toBe(QUICK_REPEAT_MIN);
    expect(clampQuickRepeat(10_000)).toBe(QUICK_REPEAT_MAX);
    expect(clampQuickRepeat(Number.NaN)).toBe(DEFAULT_QUICK_REPEAT_MINUTES);
    expect(clampQuickRepeat(29.6)).toBe(30);
  });
});
