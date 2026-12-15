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
    expect(r.rows).toEqual([{ line: 2, chewed_at: '2026-03-01T14:22:05.123Z', note: 'desk', flavor: null }]);
    expect(r.problems).toEqual([]);
    expect(r.unknownFlavors).toEqual({ count: 0, names: [] });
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

describe('readImport flavours', () => {
  const LIST = ['Peppermint', 'Wintermint', 'Spearmint'];

  it('still reads files without a flavor column (no flavour)', () => {
    const r = readImport('date,time,note,iso\n,,desk,2026-12-01T12:00:00Z\n', NOW, LIST);
    expect(r.rows.map((x) => x.flavor)).toEqual([null]);
  });

  it('matches flavours in any case to the names in the list', () => {
    const r = readImport(
      'iso,flavor\n2026-12-01T12:00:00Z,peppermint\n2026-12-01T13:00:00Z,WINTERMINT\n2026-12-01T14:00:00Z, Spearmint \n2026-12-01T15:00:00Z,\n',
      NOW,
      LIST,
    );
    expect(r.rows.map((x) => x.flavor)).toEqual(['Peppermint', 'Wintermint', 'Spearmint', null]);
    expect(r.unknownFlavors).toEqual({ count: 0, names: [] });
  });

  it('accepts a "flavour" header and "No flavour" cells', () => {
    const r = readImport('iso,flavour\n2026-12-01T12:00:00Z,No flavour\n2026-12-01T13:00:00Z,Wintermint\n', NOW, LIST);
    expect(r.rows.map((x) => x.flavor)).toEqual([null, 'Wintermint']);
    expect(r.unknownFlavors.count).toBe(0);
  });

  it('imports flavours not in the list as no flavour and reports them', () => {
    const r = readImport(
      'iso,flavor\n2026-12-01T12:00:00Z,Cinnamon\n2026-12-01T13:00:00Z,cinnamon\n2026-12-01T14:00:00Z,Bubblegum\n',
      NOW,
      ['Peppermint', 'Wintermint'],
    );
    expect(r.rows.map((x) => x.flavor)).toEqual([null, null, null]);
    expect(r.unknownFlavors).toEqual({ count: 3, names: ['Cinnamon', 'cinnamon', 'Bubblegum'] });
    expect(r.problems).toEqual([]);
  });

  it('uses Peppermint and Wintermint when no list is given', () => {
    const r = readImport('iso,flavor\n2026-12-01T12:00:00Z,wintermint\n', NOW);
    expect(r.rows[0].flavor).toBe('Wintermint');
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
  it('exports date,time,flavor,note,iso in Toronto time and round-trips', () => {
    const pieces = [
      { chewed_at: '2026-11-01T06:30:00Z', note: 'fall back, "again"', flavor: 'Wintermint' },
      { chewed_at: '2026-11-01T05:30:00+00:00', note: null },
    ];
    const csv = toCsv(pieces);
    expect(csv).toBe(
      'date,time,flavor,note,iso\n' +
        '2026-11-01,01:30,,,2026-11-01T05:30:00.000Z\n' +
        '2026-11-01,01:30,Wintermint,"fall back, ""again""",2026-11-01T06:30:00.000Z\n',
    );
    const back = readImport(csv, NOW);
    expect(back.rows.map((r) => [r.chewed_at, r.flavor, r.note])).toEqual([
      ['2026-11-01T05:30:00.000Z', null, null],
      ['2026-11-01T06:30:00.000Z', 'Wintermint', 'fall back, "again"'],
    ]);
  });
});
