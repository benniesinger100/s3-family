import { describe, expect, it } from 'vitest';
import { parseCsv, planImport, readImport, toCsv } from './csv';

const NOW = Date.parse('2026-12-10T17:00:00Z');

describe('parseCsv', () => {
  it('handles quotes, commas, newlines, CRLF and a BOM', () => {
    const text = '﻿date,time,note,iso\r\n2026-12-01,09:00,"walk, then ""coffee""",x\r\n2026-12-02,10:00,"two\nlines",y\n\n';
    expect(parseCsv(text)).toEqual([
      ['date', 'time', 'note', 'iso'],
      ['2026-12-01', '09:00', 'walk, then "coffee"', 'x'],
      ['2026-12-02', '10:00', 'two\nlines', 'y'],
    ]);
  });
});

describe('readImport', () => {
  it('uses the iso column from the old tracker', () => {
    const r = readImport('date,time,note,iso\n2026-03-01,9:22 AM,desk,2026-03-01T14:22:05.123Z\n', NOW);
    expect(r.rows).toEqual([{ line: 2, chewed_at: '2026-03-01T14:22:05.123Z', note: 'desk' }]);
    expect(r.problems).toEqual([]);
  });

  it('falls back to date + time as Toronto local time when iso is blank', () => {
    const r = readImport('date,time,note,iso\n2026-07-01,08:30,,\n12/10/2026,2:05 PM,x,\n', NOW);
    expect(r.rows.map((x) => x.chewed_at)).toEqual(['2026-07-01T12:30:00.000Z']);
    expect(r.problems).toEqual([{ line: 3, reason: 'time is in the future' }]);
  });

  it('reports unreadable rows and shortens long notes', () => {
    const long = 'n'.repeat(200);
    const r = readImport(`iso,note\nnot a date,\n2026-12-01T12:00:00Z,${long}\n`, NOW);
    expect(r.problems).toEqual([{ line: 2, reason: 'can\'t read time "not a date"' }]);
    expect([...(r.rows[0].note ?? '')]).toHaveLength(140);
    expect(r.notesShortened).toBe(1);
  });

  it('rejects files without a usable header', () => {
    expect(() => readImport('a,b\n1,2\n', NOW)).toThrow(/header/);
    expect(() => readImport('', NOW)).toThrow(/empty/);
  });
});

describe('planImport', () => {
  it('skips exact-timestamp duplicates against existing data and within the file', () => {
    const r = readImport(
      'date,time,note,iso\n,,a,2026-12-01T12:00:00Z\n,,b,2026-12-01T12:00:00.000Z\n,,c,2026-12-01T12:00:01Z\n,,d,2026-12-02T12:00:00Z\n',
      NOW,
    );
    const plan = planImport(r.rows, [Date.parse('2026-12-02T12:00:00+00:00')]);
    expect(plan.toInsert.map((x) => x.note)).toEqual(['a', 'c']);
    expect(plan.duplicates).toBe(2);
  });
});

describe('toCsv', () => {
  it('exports date,time,note,iso in Toronto time and round-trips', () => {
    const pieces = [
      { chewed_at: '2026-11-01T06:30:00Z', note: 'fall back, "again"' },
      { chewed_at: '2026-11-01T05:30:00+00:00', note: null },
    ];
    const csv = toCsv(pieces);
    expect(csv).toBe(
      'date,time,note,iso\n' +
        '2026-11-01,01:30,,2026-11-01T05:30:00.000Z\n' +
        '2026-11-01,01:30,"fall back, ""again""",2026-11-01T06:30:00.000Z\n',
    );
    const back = readImport(csv, NOW);
    expect(back.rows.map((r) => [r.chewed_at, r.note])).toEqual([
      ['2026-11-01T05:30:00.000Z', null],
      ['2026-11-01T06:30:00.000Z', 'fall back, "again"'],
    ]);
  });
});
