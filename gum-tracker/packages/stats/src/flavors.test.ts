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
