import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  addDays,
  averagePerDay,
  busiestHour,
  busiestHourSentence,
  computeSummary,
  computeWidget,
  dailySeries,
  dateKey,
  daysBetween,
  dayRange,
  formatClock,
  formatDayLabel,
  formatDuration,
  gapsForDay,
  groupByDay,
  hourHistogram,
  hourLabel,
  hourOf,
  offsetMinutes,
  parseDateKey,
  parseInstant,
  percentChange,
  staggeredTimes,
  startOfDay,
  todayPhrase,
  validateLogInput,
  zonedTimeToUtc,
} from './stats';

// 2026 DST in Toronto:
//   spring forward: Sun Mar 8, 02:00 EST -> 03:00 EDT (07:00Z)
//   fall back:      Sun Nov 1, 02:00 EDT -> 01:00 EST (06:00Z)
const Z = (iso: string) => Date.parse(iso);
const piece = (iso: string) => ({ chewed_at: iso });

describe('Toronto day boundaries', () => {
  it('splits days at local midnight in winter (UTC-5)', () => {
    expect(dateKey('2026-12-10T04:59:59.999Z')).toBe('2026-12-09');
    expect(dateKey('2026-12-10T05:00:00Z')).toBe('2026-12-10');
    expect(startOfDay('2026-12-10')).toBe(Z('2026-12-10T05:00:00Z'));
  });

  it('splits days at local midnight in summer (UTC-4)', () => {
    expect(dateKey('2026-07-01T03:59:59Z')).toBe('2026-06-30');
    expect(dateKey('2026-07-01T04:00:00Z')).toBe('2026-07-01');
    expect(startOfDay('2026-07-01')).toBe(Z('2026-07-01T04:00:00Z'));
  });

  it('handles year boundaries', () => {
    expect(dateKey('2027-01-01T04:59:00Z')).toBe('2026-12-31');
    expect(dateKey('2027-01-01T05:00:00Z')).toBe('2027-01-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('reports the right offsets either side of each transition', () => {
    expect(offsetMinutes('2026-03-08T06:59:59Z')).toBe(-300);
    expect(offsetMinutes('2026-03-08T07:00:00Z')).toBe(-240);
    expect(offsetMinutes('2026-11-01T05:59:59Z')).toBe(-240);
    expect(offsetMinutes('2026-11-01T06:00:00Z')).toBe(-300);
  });

  it('makes the spring-forward day 23 hours and the fall-back day 25 hours', () => {
    const len = (k: string) => {
      const [a, b] = dayRange(k);
      return (b - a) / HOUR_MS;
    };
    expect(len('2026-03-07')).toBe(24);
    expect(len('2026-03-08')).toBe(23);
    expect(len('2026-03-09')).toBe(24);
    expect(len('2026-10-31')).toBe(24);
    expect(len('2026-11-01')).toBe(25);
    expect(len('2026-11-02')).toBe(24);
  });

  it('resolves ambiguous (fall-back) and missing (spring-forward) wall times', () => {
    // 01:30 happens twice on Nov 1: pick the earlier (EDT) one.
    expect(zonedTimeToUtc('2026-11-01', 1, 30)).toBe(Z('2026-11-01T05:30:00Z'));
    // 02:30 doesn't exist on Mar 8: move forward to 03:30 EDT.
    expect(zonedTimeToUtc('2026-03-08', 2, 30)).toBe(Z('2026-03-08T07:30:00Z'));
    expect(zonedTimeToUtc('2026-03-08', 1, 59)).toBe(Z('2026-03-08T06:59:00Z'));
    expect(zonedTimeToUtc('2026-03-08', 3, 0)).toBe(Z('2026-03-08T07:00:00Z'));
  });

  it('assigns both 1 AM hours of the fall-back day to Nov 1, hour 1', () => {
    expect(dateKey('2026-11-01T05:30:00Z')).toBe('2026-11-01');
    expect(dateKey('2026-11-01T06:30:00Z')).toBe('2026-11-01');
    expect(hourOf('2026-11-01T05:30:00Z')).toBe(1);
    expect(hourOf('2026-11-01T06:30:00Z')).toBe(1);
    // 23:59 EST on Nov 1 is 04:59Z on Nov 2.
    expect(dateKey('2026-11-02T04:59:00Z')).toBe('2026-11-01');
    expect(dateKey('2026-11-02T05:00:00Z')).toBe('2026-11-02');
  });

  it('validates date keys', () => {
    expect(() => parseDateKey('2026-02-30')).toThrow();
    expect(() => parseDateKey('2026-1-01')).toThrow();
    expect(daysBetween('2026-03-01', '2026-03-15')).toBe(14);
    expect(daysBetween('2026-11-08', '2026-10-25')).toBe(-14);
  });
});

describe('computeSummary', () => {
  const now = '2026-12-10T17:00:00Z'; // Dec 10, 12:00 EST

  it('handles no data at all', () => {
    expect(computeSummary({ pieces: [], now })).toEqual({
      date: '2026-12-10',
      today_count: 0,
      daily_limit: 8,
      remaining: 8,
      over_limit: false,
      last_chewed_at: null,
      avg_7d: null,
      avg_prev_7d: null,
      quick_repeat_minutes: 30,
      short_gaps_today: 0,
      shortest_gap_today_ms: null,
      short_gaps_14d: Array.from({ length: 14 }, (_, i) => ({ date: addDays('2026-12-10', i - 13), count: 0 })),
      quick_repeat_until: null,
      flavors: ['Peppermint', 'Wintermint'],
      last_flavor: 'Peppermint',
      today_by_flavor: [
        { flavor: 'Peppermint', count: 0 },
        { flavor: 'Wintermint', count: 0 },
      ],
      flavors_14d: Array.from({ length: 14 }, (_, i) => ({
        date: addDays('2026-12-10', i - 13),
        count: 0,
        by_flavor: [
          { flavor: 'Peppermint', count: 0 },
          { flavor: 'Wintermint', count: 0 },
        ],
      })),
      flavor_stats: ['Peppermint', 'Wintermint'].map((flavor) => ({
        flavor,
        avg_7d: null,
        next_gap_today_ms: null,
        next_gaps_today: 0,
        next_gap_14d_ms: null,
        next_gaps_14d: 0,
      })),
    });
  });

  it('counts only pieces from the current Toronto day', () => {
    const s = computeSummary({
      pieces: [piece('2026-12-10T04:59:00Z'), piece('2026-12-10T05:00:00Z'), piece('2026-12-10T16:59:00Z')],
      now,
    });
    expect(s.today_count).toBe(2);
    expect(s.last_chewed_at).toBe('2026-12-10T16:59:00.000Z');
  });

  it('computes remaining and over_limit (strictly above the limit)', () => {
    const three = [1, 2, 3].map((h) => piece(`2026-12-10T1${h}:00:00Z`));
    expect(computeSummary({ pieces: three, now, dailyLimit: 3 })).toMatchObject({ remaining: 0, over_limit: false });
    const four = [...three, piece('2026-12-10T14:00:00Z')];
    expect(computeSummary({ pieces: four, now, dailyLimit: 3 })).toMatchObject({ today_count: 4, remaining: 0, over_limit: true });
  });

  it('defaults and clamps the daily limit', () => {
    expect(computeSummary({ pieces: [], now, dailyLimit: null }).daily_limit).toBe(8);
    expect(computeSummary({ pieces: [], now, dailyLimit: 100 }).daily_limit).toBe(40);
    expect(computeSummary({ pieces: [], now, dailyLimit: 0 }).daily_limit).toBe(1);
  });

  it('averages the 7 full days before today and the 7 before that', () => {
    const pieces: { chewed_at: string }[] = [];
    // Days -14..-8: 10/day; days -7..-1: 6/day; today: 2.
    for (let d = 14; d >= 1; d--) {
      const key = addDays('2026-12-10', -d);
      const n = d >= 8 ? 10 : 6;
      for (let i = 0; i < n; i++) pieces.push(piece(new Date(zonedTimeToUtc(key, 9 + i, 0)).toISOString()));
    }
    pieces.push(piece('2026-12-10T14:00:00Z'), piece('2026-12-10T15:00:00Z'));
    const s = computeSummary({ pieces, now });
    expect(s.avg_7d).toBe(6);
    expect(s.avg_prev_7d).toBe(10);
    expect(percentChange(s.avg_7d, s.avg_prev_7d)).toBeCloseTo(-40);
  });

  it('counts gap days (no pieces) as zero once tracking has begun', () => {
    const s = computeSummary({
      pieces: [piece('2026-12-08T15:00:00Z'), piece('2026-12-08T16:00:00Z'), piece('2026-12-05T15:00:00Z')],
      firstChewedAt: '2026-10-01T12:00:00Z',
      now,
    });
    expect(s.avg_7d).toBe(0.43); // 3 pieces / 7 days
    expect(s.avg_prev_7d).toBe(0); // tracked, but nothing chewed
  });

  it('ignores days before tracking began', () => {
    // First piece ever was 3 days ago.
    const s = computeSummary({
      pieces: [piece('2026-12-07T15:00:00Z'), piece('2026-12-07T16:00:00Z'), piece('2026-12-09T15:00:00Z')],
      now,
    });
    expect(s.avg_7d).toBe(1); // 3 pieces over Dec 7, 8, 9
    expect(s.avg_prev_7d).toBeNull();
  });

  it('returns null averages when tracking started today', () => {
    const s = computeSummary({ pieces: [piece('2026-12-10T15:00:00Z')], now });
    expect(s.avg_7d).toBeNull();
    expect(s.avg_prev_7d).toBeNull();
  });

  it('uses the provided last_chewed_at even if older than the pieces window', () => {
    const s = computeSummary({ pieces: [], now, lastChewedAt: '2026-11-02T12:00:00Z', firstChewedAt: '2026-01-01T12:00:00Z' });
    expect(s.last_chewed_at).toBe('2026-11-02T12:00:00.000Z');
    expect(s.avg_7d).toBe(0);
  });

  it('is correct on the spring-forward day', () => {
    // Pieces at 00:30 EST, 03:30 EDT and 23:30 EDT on Mar 8, and 00:10 EDT on Mar 9.
    const pieces = [
      piece('2026-03-08T05:30:00Z'),
      piece('2026-03-08T07:30:00Z'),
      piece('2026-03-09T03:30:00Z'),
      piece('2026-03-09T04:10:00Z'),
    ];
    const onMar8 = computeSummary({ pieces, now: '2026-03-09T03:45:00Z' }); // Mar 8, 23:45 EDT
    expect(onMar8.date).toBe('2026-03-08');
    expect(onMar8.today_count).toBe(3);
    const onMar9 = computeSummary({ pieces, now: '2026-03-09T12:00:00Z' });
    expect(onMar9.date).toBe('2026-03-09');
    expect(onMar9.today_count).toBe(1);
  });

  it('is correct on the fall-back day', () => {
    const pieces = [
      piece('2026-11-01T04:30:00Z'), // 00:30 EDT
      piece('2026-11-01T05:30:00Z'), // 01:30 EDT
      piece('2026-11-01T06:30:00Z'), // 01:30 EST (second time round)
      piece('2026-11-02T04:30:00Z'), // 23:30 EST
      piece('2026-11-02T05:00:00Z'), // Nov 2, 00:00 EST
    ];
    const s = computeSummary({ pieces, now: '2026-11-02T04:45:00Z' });
    expect(s.date).toBe('2026-11-01');
    expect(s.today_count).toBe(4);
    const next = computeSummary({ pieces, now: '2026-11-02T13:00:00Z' });
    expect(next.today_count).toBe(1);
    expect(next.avg_7d).toBe(4); // only Nov 1 tracked in the window
  });

  it('builds 7-day windows that straddle a DST change by calendar day', () => {
    const pieces: { chewed_at: string }[] = [];
    for (let d = 1; d <= 7; d++) {
      const key = addDays('2026-03-12', -d); // Mar 5..Mar 11, includes Mar 8
      pieces.push(piece(new Date(zonedTimeToUtc(key, 0, 15)).toISOString()));
      pieces.push(piece(new Date(zonedTimeToUtc(key, 23, 45)).toISOString()));
    }
    const s = computeSummary({ pieces, now: '2026-03-12T16:00:00Z', firstChewedAt: '2026-01-01T00:00:00Z' });
    expect(s.avg_7d).toBe(2);
  });
});

describe('series, gaps and hours', () => {
  it('zero-fills a 14-day series ending today, oldest first, across DST', () => {
    const series = dailySeries([piece('2026-11-01T06:30:00Z'), piece('2026-11-05T15:00:00Z')], '2026-11-10', 14);
    expect(series).toHaveLength(14);
    expect(series[0].date).toBe('2026-10-28');
    expect(series[13].date).toBe('2026-11-10');
    expect(series.find((d) => d.date === '2026-11-01')?.count).toBe(1);
    expect(series.reduce((a, d) => a + d.count, 0)).toBe(2);
  });

  it('computes average and longest gaps within a day only', () => {
    const pieces = [
      piece('2026-12-10T03:00:00Z'), // Dec 9 22:00 local: excluded
      piece('2026-12-10T16:00:00Z'), // 11:00
      piece('2026-12-10T14:00:00Z'), // 09:00 (unsorted on purpose)
      piece('2026-12-10T16:30:00Z'), // 11:30
    ];
    const g = gapsForDay(pieces, '2026-12-10');
    expect(g.count).toBe(3);
    expect(g.gaps).toEqual([2 * HOUR_MS, 30 * MINUTE_MS]);
    expect(g.avg_gap_ms).toBe(75 * MINUTE_MS);
    expect(g.longest_gap_ms).toBe(2 * HOUR_MS);
  });

  it('returns null gaps with fewer than two pieces', () => {
    expect(gapsForDay([], '2026-12-10')).toEqual({ count: 0, gaps: [], avg_gap_ms: null, longest_gap_ms: null });
    expect(gapsForDay([piece('2026-12-10T16:00:00Z')], '2026-12-10').avg_gap_ms).toBeNull();
  });

  it('measures gaps in real elapsed time across the fall-back hour', () => {
    const g = gapsForDay([piece('2026-11-01T05:30:00Z'), piece('2026-11-01T06:30:00Z')], '2026-11-01');
    expect(g.longest_gap_ms).toBe(HOUR_MS); // both read "1:30" on the clock
  });

  it('buckets the last 30 days by Toronto hour', () => {
    const now = '2026-12-10T20:00:00Z';
    const pieces = [
      piece('2026-12-10T20:10:00Z'), // 15:10 local
      piece('2026-12-09T20:59:00Z'), // 15:59
      piece('2026-12-01T14:00:00Z'), // 09:00
      piece('2026-11-11T05:00:00Z'), // Nov 11 00:00, first day of the 30-day window
      piece('2026-11-11T04:59:00Z'), // Nov 10 23:59, outside
    ];
    const hist = hourHistogram(pieces, now, 30);
    expect(hist[15]).toBe(2);
    expect(hist[9]).toBe(1);
    expect(hist[0]).toBe(1);
    expect(hist[23]).toBe(0);
    expect(busiestHour(hist)).toEqual({ hour: 15, count: 2 });
    expect(busiestHourSentence(hist)).toBe('Your busiest hour is 3 PM–4 PM: 2 pieces over the last 30 days.');
  });

  it('handles empty and tied histograms', () => {
    const empty = new Array(24).fill(0);
    expect(busiestHour(empty)).toBeNull();
    expect(busiestHourSentence(empty)).toBe('No pieces in the last 30 days.');
    const tied = new Array(24).fill(0);
    tied[20] = 3;
    tied[8] = 3;
    expect(busiestHour(tied)).toEqual({ hour: 8, count: 3 });
    expect(busiestHourSentence(tied)).toContain('tied');
  });

  it('groups pieces by day, newest first', () => {
    const groups = groupByDay([
      piece('2026-12-09T15:00:00Z'),
      piece('2026-12-10T15:00:00Z'),
      piece('2026-12-10T16:00:00Z'),
      piece('2026-12-10T04:00:00Z'), // Dec 9 23:00
    ]);
    expect(groups.map((g) => [g.date, g.items.length])).toEqual([
      ['2026-12-10', 2],
      ['2026-12-09', 2],
    ]);
    expect(groups[0].items[0].chewed_at).toBe('2026-12-10T16:00:00Z');
  });

  it('averagePerDay returns null when nothing in the window was tracked', () => {
    expect(averagePerDay([], '2026-12-01', '2026-12-07', null)).toBeNull();
    expect(averagePerDay([], '2026-12-01', '2026-12-07', '2026-12-08')).toBeNull();
  });
});

describe('validateLogInput', () => {
  const now = Z('2026-12-10T17:00:00Z');

  it('defaults to one piece, now, no note', () => {
    expect(validateLogInput({}, now)).toEqual({ ok: true, value: { note: null, chewedAtMs: now, count: 1, flavor: null } });
    expect(validateLogInput(undefined, now).ok).toBe(true);
  });

  it('rejects non-object bodies', () => {
    expect(validateLogInput([], now)).toMatchObject({ ok: false, error: 'invalid_body' });
    expect(validateLogInput('hi', now)).toMatchObject({ ok: false, error: 'invalid_body' });
  });

  it('trims notes and enforces 140 characters (counting emoji as one)', () => {
    expect(validateLogInput({ note: '  after lunch ' }, now)).toMatchObject({ ok: true, value: { note: 'after lunch' } });
    expect(validateLogInput({ note: '   ' }, now)).toMatchObject({ ok: true, value: { note: null } });
    expect(validateLogInput({ note: 'x'.repeat(140) }, now).ok).toBe(true);
    expect(validateLogInput({ note: '🍬'.repeat(140) }, now).ok).toBe(true);
    expect(validateLogInput({ note: 'x'.repeat(141) }, now)).toMatchObject({ ok: false, error: 'invalid_note' });
    expect(validateLogInput({ note: 42 }, now)).toMatchObject({ ok: false, error: 'invalid_note' });
  });

  it('rejects times more than a minute in the future', () => {
    expect(validateLogInput({ chewed_at: new Date(now + 60_000).toISOString() }, now).ok).toBe(true);
    expect(validateLogInput({ chewed_at: new Date(now + 61_000).toISOString() }, now)).toMatchObject({
      ok: false,
      error: 'future_chewed_at',
    });
  });

  it('accepts offsets and reads offset-less times as Toronto local', () => {
    expect(validateLogInput({ chewed_at: '2026-12-10T09:30:00-05:00' }, now)).toMatchObject({
      value: { chewedAtMs: Z('2026-12-10T14:30:00Z') },
    });
    expect(validateLogInput({ chewed_at: '2026-12-10T09:30' }, now)).toMatchObject({
      value: { chewedAtMs: Z('2026-12-10T14:30:00Z') },
    });
    expect(validateLogInput({ chewed_at: 'yesterday' }, now)).toMatchObject({ ok: false, error: 'invalid_chewed_at' });
    expect(validateLogInput({ chewed_at: '2026-12-10' }, now)).toMatchObject({ ok: false, error: 'invalid_chewed_at' });
    expect(validateLogInput({ chewed_at: '1999-12-31T12:00:00Z' }, now)).toMatchObject({ ok: false });
  });

  it('accepts counts 1-10 (numbers or numeric strings)', () => {
    expect(validateLogInput({ count: 3 }, now)).toMatchObject({ value: { count: 3 } });
    expect(validateLogInput({ count: '10' }, now)).toMatchObject({ value: { count: 10 } });
    for (const bad of [0, 11, 2.5, -1, 'two', true]) {
      expect(validateLogInput({ count: bad }, now)).toMatchObject({ ok: false, error: 'invalid_count' });
    }
  });

  it('staggers batches one minute apart, newest first, never later than the base', () => {
    expect(staggeredTimes(now, 3)).toEqual([now, now - MINUTE_MS, now - 2 * MINUTE_MS]);
  });
});

describe('parseInstant', () => {
  it('parses supported formats and rejects the rest', () => {
    expect(parseInstant('2026-12-10T14:05:00Z')).toBe(Z('2026-12-10T14:05:00Z'));
    expect(parseInstant('2026-12-10T14:05:00.123+01:00')).toBe(Z('2026-12-10T13:05:00.123Z'));
    expect(parseInstant('2026-07-01 08:00')).toBe(Z('2026-07-01T12:00:00Z'));
    expect(parseInstant(Z('2026-12-10T14:05:00Z'))).toBe(Z('2026-12-10T14:05:00Z'));
    expect(parseInstant('2026-13-01T00:00')).toBeNaN();
    expect(parseInstant('2026-12-10T25:00')).toBeNaN();
    expect(parseInstant('Dec 10 2026')).toBeNaN();
    expect(parseInstant(null)).toBeNaN();
  });
});

describe('formatting', () => {
  it('formats durations', () => {
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(12 * MINUTE_MS)).toBe('12m');
    expect(formatDuration(65 * MINUTE_MS)).toBe('1h 05m');
    expect(formatDuration(DAY_MS + 3 * HOUR_MS)).toBe('1d 3h');
    expect(formatDuration(-5)).toBe('0s');
  });

  it('formats clock times and day labels in Toronto time', () => {
    expect(formatClock('2026-12-10T19:05:00Z')).toBe('2:05 PM');
    expect(formatClock('2026-07-10T19:05:00Z')).toBe('3:05 PM');
    expect(formatDayLabel('2026-12-10', '2026-12-10')).toBe('Today');
    expect(formatDayLabel('2026-12-09', '2026-12-10')).toBe('Yesterday');
    expect(formatDayLabel('2026-12-08', '2026-12-10')).toBe('Tue, Dec 8');
    expect(hourLabel(0)).toBe('12 AM');
    expect(hourLabel(12)).toBe('12 PM');
    expect(hourLabel(24)).toBe('12 AM');
  });

  it('phrases today’s count for notifications', () => {
    expect(todayPhrase({ today_count: 3, daily_limit: 8, remaining: 5, over_limit: false })).toBe('3 today (5 left)');
    expect(todayPhrase({ today_count: 10, daily_limit: 8, remaining: 0, over_limit: true })).toBe(
      '10 today (2 over your limit of 8)',
    );
  });

  it('percentChange guards against missing or zero baselines', () => {
    expect(percentChange(5, 4)).toBe(25);
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(null, 4)).toBeNull();
  });
});

describe('computeWidget', () => {
  // Noon in Toronto on Thu 2026-12-10 (EST, UTC-5).
  const now = Date.parse('2026-12-10T17:00:00Z');
  const at = (iso: string) => ({ chewed_at: iso });

  it('returns the summary plus 14 zero-filled Toronto days ending today', () => {
    const pieces = [
      at('2026-12-10T15:00:00Z'), // today 10 AM
      at('2026-12-10T04:30:00Z'), // 11:30 PM on Dec 9 in Toronto, not today
      at('2026-11-27T14:00:00Z'), // the oldest day in the chart
      at('2026-11-26T14:00:00Z'), // one day too old for the chart
    ];
    const w = computeWidget({ pieces, now, dailyLimit: 6, recent: [] });
    expect(w).toMatchObject(computeSummary({ pieces, now, dailyLimit: 6 }));
    expect(w.days).toHaveLength(14);
    expect(w.days[0]).toEqual({ date: '2026-11-27', count: 1 });
    expect(w.days[13]).toEqual({ date: '2026-12-10', count: 1 });
    expect(w.days[12]).toEqual({ date: '2026-12-09', count: 1 });
    expect(w.days.reduce((n, d) => n + d.count, 0)).toBe(3);
    expect(w.today_count).toBe(1);
  });

  it('counts the hour-of-day strip over the last 30 days, today included', () => {
    const pieces = [
      at('2026-12-10T13:15:00Z'), // 8 AM today
      at('2026-11-11T13:15:00Z'), // 8 AM, 29 days ago: the oldest day counted
      at('2026-11-10T13:15:00Z'), // 30 days ago: outside the window
      at('2026-12-01T01:30:00Z'), // 8:30 PM on Nov 30
    ];
    const w = computeWidget({ pieces, now, recent: [] });
    expect(w.hours).toHaveLength(24);
    expect(w.hours_days).toBe(30);
    expect(w.hours[8]).toBe(2);
    expect(w.hours[20]).toBe(1);
    expect(w.hours.reduce((a, b) => a + b, 0)).toBe(3);
  });

  it('lists at most 5 recent pieces with Toronto time and day labels, and uses the newest as last_chewed_at', () => {
    const recent = [
      { chewed_at: '2026-12-10T16:05:00Z', note: 'after lunch' },
      { chewed_at: '2026-12-10T04:30:00Z', note: null },
      { chewed_at: '2026-12-08T20:00:00Z', note: 'driving' },
      { chewed_at: '2026-12-08T19:00:00Z', note: null },
      { chewed_at: '2026-12-08T18:00:00Z', note: null },
      { chewed_at: '2026-12-08T17:00:00Z', note: null },
    ];
    const w = computeWidget({ pieces: recent, now, recent });
    expect(w.recent).toHaveLength(5);
    expect(w.recent[0]).toEqual({ chewed_at: '2026-12-10T16:05:00.000Z', time: '11:05 AM', day: 'Today', note: 'after lunch', flavor: null });
    expect(w.recent[1]).toMatchObject({ time: '11:30 PM', day: 'Yesterday', note: null });
    expect(w.recent[2]).toMatchObject({ time: '3:00 PM', day: 'Tue, Dec 8', note: 'driving' });
    expect(w.last_chewed_at).toBe('2026-12-10T16:05:00.000Z');
  });

  it('handles no pieces at all', () => {
    const w = computeWidget({ pieces: [], now, recent: [] });
    expect(w).toMatchObject({ today_count: 0, daily_limit: 8, last_chewed_at: null, avg_7d: null, avg_prev_7d: null, recent: [] });
    expect(w.days.every((d) => d.count === 0)).toBe(true);
    expect(w.hours.every((h) => h === 0)).toBe(true);
  });
});
