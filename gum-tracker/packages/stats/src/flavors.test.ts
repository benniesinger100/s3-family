import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FLAVORS,
  NO_FLAVOR,
  computeSummary,
  computeWidget,
  countByFlavor,
  currentFlavor,
  dailyFlavorSeries,
  flavorBadges,
  flavorKeys,
  flavorLabel,
  flavorParts,
  matchFlavor,
  normaliseFlavors,
  resolveFlavor,
  validateLogInput,
  zonedTimeToUtc,
  type SourcedPiece,
} from './stats';

/** Toronto wall time → ISO. */
const T = (day: string, h: number, m: number) => new Date(zonedTimeToUtc(day, h, m)).toISOString();
const piece = (iso: string, flavor?: string | null): SourcedPiece => ({ chewed_at: iso, source: 'tap', flavor });
const D = '2026-12-10';
const LIST = ['Peppermint', 'Wintermint'];

describe('flavour list and matching', () => {
  it('defaults to Peppermint and Wintermint', () => {
    expect(DEFAULT_FLAVORS).toEqual(['Peppermint', 'Wintermint']);
    expect(normaliseFlavors(null)).toEqual(LIST);
    expect(normaliseFlavors([])).toEqual(LIST);
    expect(normaliseFlavors(['  ', 7])).toEqual(LIST);
  });

  it('cleans a stored list: trims, drops blanks and case-insensitive repeats, keeps the order', () => {
    expect(normaliseFlavors([' Wintermint', 'Peppermint', 'peppermint', '', 'Spearmint '])).toEqual(['Wintermint', 'Peppermint', 'Spearmint']);
  });

  it('matches a flavour case-insensitively and returns the stored spelling', () => {
    expect(matchFlavor('wintermint', LIST)).toBe('Wintermint');
    expect(matchFlavor('  PEPPERMINT ', LIST)).toBe('Peppermint');
    expect(matchFlavor('Spearmint', LIST)).toBeNull();
    expect(matchFlavor('', LIST)).toBeNull();
    expect(matchFlavor(3, LIST)).toBeNull();
  });

  it('the current flavour is the last one picked while it is listed, else the first', () => {
    expect(currentFlavor('Wintermint', LIST)).toBe('Wintermint');
    expect(currentFlavor('wintermint', LIST)).toBe('Wintermint');
    expect(currentFlavor(null, LIST)).toBe('Peppermint');
    expect(currentFlavor('Spearmint', LIST)).toBe('Peppermint');
    expect(currentFlavor(undefined, [])).toBe('Peppermint');
  });

  it('labels pieces without a flavour "No flavour"', () => {
    expect(flavorLabel('Wintermint')).toBe('Wintermint');
    expect(flavorLabel(null)).toBe(NO_FLAVOR);
    expect(NO_FLAVOR).toBe('No flavour');
  });

  it('badges are first letters, longer only when two flavours share one', () => {
    expect([...flavorBadges(LIST)]).toEqual([
      ['Peppermint', 'P'],
      ['Wintermint', 'W'],
    ]);
    expect(flavorBadges(['Peppermint', 'Pineapple', 'Wintermint']).get('Pineapple')).toBe('Pi');
    expect(flavorBadges(['Peppermint', 'Pineapple']).get('Peppermint')).toBe('Pe');
  });
});

describe('resolveFlavor (POST /log)', () => {
  it('accepts a listed flavour in any case', () => {
    expect(resolveFlavor('WINTERMINT', LIST, 'Peppermint')).toEqual({ ok: true, value: 'Wintermint' });
  });

  it('uses the last flavour when none is given, or the first if there is none', () => {
    expect(resolveFlavor(null, LIST, 'Wintermint')).toEqual({ ok: true, value: 'Wintermint' });
    expect(resolveFlavor(undefined, LIST, null)).toEqual({ ok: true, value: 'Peppermint' });
    expect(resolveFlavor('   ', LIST, 'Wintermint')).toEqual({ ok: true, value: 'Wintermint' });
  });

  it('refuses a flavour that is not in the list, naming the choices', () => {
    expect(resolveFlavor('Spearmint', LIST, null)).toEqual({
      ok: false,
      error: 'invalid_flavor',
      field: 'flavor',
      message: 'Unknown flavour "Spearmint". Use one of: Peppermint, Wintermint.',
    });
  });

  it('validateLogInput passes the flavour through and checks its type and length', () => {
    const now = Date.parse('2026-12-10T17:00:00Z');
    const ok = validateLogInput({ flavor: ' wintermint ' }, now);
    expect(ok.ok && ok.value.flavor).toBe('wintermint');
    const none = validateLogInput({}, now);
    expect(none.ok && none.value.flavor).toBeNull();
    const bad = validateLogInput({ flavor: 3 }, now);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toBe('invalid_flavor');
    const long = validateLogInput({ flavor: 'x'.repeat(41) }, now);
    expect(!long.ok && long.field).toBe('flavor');
  });
});

describe('counting by flavour', () => {
  const pieces = [
    piece(T(D, 9, 0), 'Wintermint'),
    piece(T(D, 10, 0), 'Peppermint'),
    piece(T(D, 11, 0), 'Peppermint'),
    piece(T(D, 12, 0), null),
    piece(T(D, 13, 0), 'Spearmint'),
    piece(T(D, 14, 0)),
  ];

  it('orders flavours: the list, others A to Z, then no flavour', () => {
    expect(flavorKeys(pieces, LIST)).toEqual(['Peppermint', 'Wintermint', 'Spearmint', null]);
    expect(flavorKeys([], LIST)).toEqual(['Peppermint', 'Wintermint']);
  });

  it('counts each flavour, listing listed flavours even at zero', () => {
    expect(countByFlavor(pieces, LIST)).toEqual([
      { flavor: 'Peppermint', count: 2 },
      { flavor: 'Wintermint', count: 1 },
      { flavor: 'Spearmint', count: 1 },
      { flavor: null, count: 2 },
    ]);
    expect(countByFlavor([piece(T(D, 9, 0), 'Wintermint')], LIST)).toEqual([
      { flavor: 'Peppermint', count: 0 },
      { flavor: 'Wintermint', count: 1 },
    ]);
  });

  it('day parts name each flavour, and say nothing for days from before flavours', () => {
    expect(flavorParts(countByFlavor(pieces, LIST))).toEqual(['2 Peppermint', '1 Wintermint', '1 Spearmint', '2 no flavour']);
    expect(flavorParts(countByFlavor([piece(T(D, 9, 0)), piece(T(D, 10, 0))], LIST))).toEqual([]);
    expect(flavorParts(countByFlavor([piece(T(D, 9, 0), 'Peppermint')], LIST))).toEqual(['1 Peppermint']);
  });

  it('builds 14 Toronto days with the same flavours every day', () => {
    const series = dailyFlavorSeries(
      [piece(T('2026-11-26', 23, 59), 'Wintermint'), piece(T('2026-11-27', 0, 1), 'Wintermint'), piece(T(D, 8, 0), 'Peppermint'), piece(T(D, 9, 0), null)],
      D,
      14,
      LIST,
    );
    expect(series).toHaveLength(14);
    expect(series[0].date).toBe('2026-11-27');
    expect(series[0]).toEqual({
      date: '2026-11-27',
      count: 1,
      by_flavor: [
        { flavor: 'Peppermint', count: 0 },
        { flavor: 'Wintermint', count: 1 },
        { flavor: null, count: 0 },
      ],
    });
    expect(series[13].by_flavor).toEqual([
      { flavor: 'Peppermint', count: 1 },
      { flavor: 'Wintermint', count: 0 },
      { flavor: null, count: 1 },
    ]);
    for (const d of series) expect(d.by_flavor.reduce((a, c) => a + c.count, 0)).toBe(d.count);
  });

  it('counts by Toronto day across a DST change', () => {
    // Nov 1 2026 is 25 hours long: 11:30 PM EST is 04:30Z on Nov 2.
    const series = dailyFlavorSeries([piece('2026-11-02T04:30:00Z', 'Peppermint')], '2026-11-02', 2, LIST);
    expect(series.map((d) => [d.date, d.count])).toEqual([
      ['2026-11-01', 1],
      ['2026-11-02', 0],
    ]);
  });
});

describe('summary and widget fields', () => {
  const now = Date.parse(T(D, 15, 0));
  const pieces = [piece(T(D, 9, 0), 'Peppermint'), piece(T(D, 10, 0), 'Wintermint'), piece(T(D, 11, 0), 'Peppermint'), piece(T('2026-12-09', 9, 0), 'Wintermint')];

  it('reports the list, the current flavour, today by flavour and the 14-day series', () => {
    const s = computeSummary({ pieces, now, flavors: LIST, lastFlavor: 'Wintermint' });
    expect(s.flavors).toEqual(LIST);
    expect(s.last_flavor).toBe('Wintermint');
    expect(s.today_by_flavor).toEqual([
      { flavor: 'Peppermint', count: 2 },
      { flavor: 'Wintermint', count: 1 },
    ]);
    expect(s.flavors_14d).toHaveLength(14);
    expect(s.flavors_14d[12]).toEqual({ date: '2026-12-09', count: 1, by_flavor: [{ flavor: 'Peppermint', count: 0 }, { flavor: 'Wintermint', count: 1 }] });
    expect(s.flavors_14d[13].count).toBe(s.today_count);
  });

  it('falls back to the default list and its first flavour with no settings', () => {
    const s = computeSummary({ pieces: [], now });
    expect(s.flavors).toEqual(LIST);
    expect(s.last_flavor).toBe('Peppermint');
    expect(s.today_by_flavor).toEqual([
      { flavor: 'Peppermint', count: 0 },
      { flavor: 'Wintermint', count: 0 },
    ]);
  });

  it("the widget adds each recent piece's flavour", () => {
    const w = computeWidget({ pieces, now, recent: [{ chewed_at: T(D, 11, 0), note: null, flavor: 'Peppermint' }, { chewed_at: T(D, 10, 0), note: 'x' }] });
    expect(w.recent.map((r) => r.flavor)).toEqual(['Peppermint', null]);
    expect(w.today_by_flavor.map((c) => c.count)).toEqual([2, 1]);
  });
});

describe('per-flavour stats: pieces per day and time until the next piece', () => {
  const now = T(D, 20, 0);
  const H = 3_600_000;
  const M = 60_000;
  // Dec 3-9 (the 7 full days before today): Dec 8 has 3P 1W, Dec 9 has 2W 1 none; tracking began Dec 8.
  // Today (Dec 10): P 9:00, W 10:30, P 11:00, P 13:00; the overnight gap from Dec 9 is not counted.
  const pieces: SourcedPiece[] = [
    piece(T('2026-12-08', 9, 0), 'Peppermint'),
    piece(T('2026-12-08', 11, 0), 'Wintermint'),
    piece(T('2026-12-08', 12, 0), 'Peppermint'),
    piece(T('2026-12-08', 15, 0), 'Peppermint'),
    piece(T('2026-12-09', 10, 0), 'Wintermint'),
    piece(T('2026-12-09', 14, 0), null),
    piece(T('2026-12-09', 21, 0), 'Wintermint'),
    piece(T(D, 9, 0), 'Peppermint'),
    piece(T(D, 10, 30), 'Wintermint'),
    piece(T(D, 11, 0), 'Peppermint'),
    piece(T(D, 13, 0), 'Peppermint'),
  ];
  const byFlavor = (s: { flavor_stats: { flavor: string | null }[] }) => new Map(s.flavor_stats.map((f) => [f.flavor, f]));

  it('pieces per day per flavour use the 7-day window from the first tracked day, and add up to avg_7d', () => {
    const s = computeSummary({ pieces, now, flavors: LIST });
    expect(s.avg_7d).toBe(3.5); // 7 pieces over Dec 8-9
    expect(s.flavor_stats.map((f) => [f.flavor, f.avg_7d])).toEqual([
      ['Peppermint', 1.5],
      ['Wintermint', 1.5],
      [null, 0.5],
    ]);
    const total = s.flavor_stats.reduce((a, f) => a + (f.avg_7d ?? 0), 0);
    expect(total).toBeCloseTo(s.avg_7d ?? 0, 5);
  });

  it('time until the next piece belongs to the earlier piece, today and over 14 days', () => {
    const f = byFlavor(computeSummary({ pieces, now, flavors: LIST }));
    // Today: P 9:00 -> 1h30, W 10:30 -> 30m, P 11:00 -> 2h; the last piece's gap is still open.
    expect(f.get('Peppermint')).toMatchObject({ next_gap_today_ms: 1.75 * H, next_gaps_today: 2 });
    expect(f.get('Wintermint')).toMatchObject({ next_gap_today_ms: 30 * M, next_gaps_today: 1 });
    // 14 days add Dec 8 (P 2h, W 1h, P 3h) and Dec 9 (W 4h, none 7h); no overnight gaps.
    expect(f.get('Peppermint')).toMatchObject({ next_gap_14d_ms: ((1.5 + 2 + 2 + 3) / 4) * H, next_gaps_14d: 4 });
    expect(f.get('Wintermint')).toMatchObject({ next_gap_14d_ms: ((0.5 + 1 + 4) / 3) * H, next_gaps_14d: 3 });
    expect(f.get(null)).toMatchObject({ next_gap_today_ms: null, next_gaps_today: 0, next_gap_14d_ms: 7 * H, next_gaps_14d: 1 });
  });

  it('skips gaps next to backfilled pieces and gaps older than 14 days', () => {
    const extra: SourcedPiece[] = [
      { chewed_at: T(D, 13, 30), source: 'backfill', flavor: 'Wintermint' },
      { chewed_at: T(D, 14, 0), source: 'tap', flavor: 'Wintermint' },
      piece(T('2026-11-20', 9, 0), 'Wintermint'),
      piece(T('2026-11-20', 9, 5), 'Wintermint'),
    ];
    const f = byFlavor(computeSummary({ pieces: [...pieces, ...extra], now, flavors: LIST }));
    // P 13:00 -> backfill 13:30 and backfill -> W 14:00 are not counted.
    expect(f.get('Peppermint')).toMatchObject({ next_gaps_today: 2, next_gaps_14d: 4 });
    expect(f.get('Wintermint')).toMatchObject({ next_gaps_today: 1, next_gaps_14d: 3 });
  });

  it('lists the flavours with nothing yet, and nothing for "No flavour" without figures', () => {
    const s = computeSummary({ pieces: [piece(T(D, 9, 0), 'Wintermint')], now, flavors: LIST });
    expect(s.flavor_stats).toEqual([
      { flavor: 'Peppermint', avg_7d: null, next_gap_today_ms: null, next_gaps_today: 0, next_gap_14d_ms: null, next_gaps_14d: 0 },
      { flavor: 'Wintermint', avg_7d: null, next_gap_today_ms: null, next_gaps_today: 0, next_gap_14d_ms: null, next_gaps_14d: 0 },
    ]);
    expect(computeSummary({ pieces: [], now }).flavor_stats.map((f) => f.flavor)).toEqual(LIST);
  });

  it('a flavour no longer in the list keeps its figures, after the listed ones', () => {
    const s = computeSummary({ pieces: [piece(T(D, 9, 0), 'Spearmint'), piece(T(D, 9, 45), 'Peppermint')], now, flavors: LIST });
    expect(s.flavor_stats.map((f) => [f.flavor, f.next_gap_today_ms])).toEqual([
      ['Peppermint', null],
      ['Wintermint', null],
      ['Spearmint', 45 * M],
    ]);
  });

  it('the widget payload carries the same figures', () => {
    const w = computeWidget({ pieces, now, recent: [] , flavors: LIST });
    expect(w.flavor_stats).toEqual(computeSummary({ pieces, now, flavors: LIST }).flavor_stats);
  });
});
