// CSV import/export. Format (same both ways, so exports re-import cleanly):
//   date,time,flavor,note,iso
//   2026-12-10,14:05,Peppermint,after lunch,2026-12-10T19:05:00.000Z
// Import uses the `iso` column; if it's missing or unreadable, falls back to
// date + time read as Toronto local time. Duplicates (same exact instant)
// are skipped. The flavor column is optional (older files have none); a blank
// cell is "No flavour", and a flavour that isn't in your list (any case) is
// imported as "No flavour" and reported.
import {
  DEFAULT_FLAVORS,
  MAX_FUTURE_MS,
  NOTE_MAX,
  NO_FLAVOR,
  TIME_ZONE,
  dateKey,
  matchFlavor,
  parseInstant,
  toMs,
  zonedParts,
  zonedTimeToUtc,
} from '@gum/stats';

/** RFC 4180 parser: quoted fields, escaped quotes, commas/newlines in quotes, CRLF, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

export interface ImportRow {
  line: number;
  chewed_at: string; // ISO, UTC
  note: string | null;
  flavor: string | null;
  /** Set when the file named a flavour that isn't in the list (so `flavor` is null). */
  unknownFlavor?: true;
}

export interface ImportProblem {
  line: number;
  reason: string;
}

export interface ParsedImport {
  rows: ImportRow[];
  problems: ImportProblem[];
  notesShortened: number;
  /** Rows whose flavour isn't in the list (imported with no flavour), and those names. */
  unknownFlavors: { count: number; names: string[] };
}

/** "2026-12-10" or "12/10/2026" → "2026-12-10". */
function parseDate(v: string): string | null {
  const t = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;
}

/** "14:05", "2:05 PM", "2:05:30 p.m." → [hour, minute, second]. */
function parseTime(v: string): [number, number, number] | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?$/i.exec(v.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  const ap = m[4]?.toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ap === 'p' ? 12 : 0);
  }
  if (h > 23 || min > 59 || sec > 59) return null;
  return [h, min, sec];
}

function truncateNote(note: string): string {
  const chars = [...note];
  return chars.length > NOTE_MAX ? chars.slice(0, NOTE_MAX - 1).join('') + '…' : note;
}

export function readImport(text: string, nowMs: number, flavors: readonly string[] = DEFAULT_FLAVORS): ParsedImport {
  const table = parseCsv(text);
  if (!table.length) throw new Error('The file is empty.');
  const header = table[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const iIso = col('iso');
  const iDate = col('date');
  const iTime = col('time');
  const iNote = col('note');
  const iFlavor = Math.max(col('flavor'), col('flavour'));
  if (iIso < 0 && (iDate < 0 || iTime < 0)) {
    throw new Error('Expected a header row with "iso" (or "date" and "time"), e.g. date,time,flavor,note,iso');
  }

  const rows: ImportRow[] = [];
  const problems: ImportProblem[] = [];
  let notesShortened = 0;
  let unknownCount = 0;
  const unknownNames = new Set<string>();
  table.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const cell = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
    let ms = NaN;
    const iso = cell(iIso);
    if (iso) ms = parseInstant(iso, TIME_ZONE);
    if (!Number.isFinite(ms) && iDate >= 0 && iTime >= 0) {
      const d = parseDate(cell(iDate));
      const t = parseTime(cell(iTime));
      if (d && t) {
        try {
          ms = zonedTimeToUtc(d, t[0], t[1], TIME_ZONE, t[2]);
        } catch {
          ms = NaN;
        }
      }
    }
    if (!Number.isFinite(ms)) {
      problems.push({ line, reason: iso ? `can't read time "${iso}"` : 'no time' });
      return;
    }
    if (ms > nowMs + MAX_FUTURE_MS) {
      problems.push({ line, reason: 'time is in the future' });
      return;
    }
    let note: string | null = cell(iNote) || null;
    if (note && [...note].length > NOTE_MAX) {
      note = truncateNote(note);
      notesShortened++;
    }
    const rawFlavor = cell(iFlavor);
    let flavor: string | null = null;
    let unknown = false;
    if (rawFlavor && rawFlavor.toLowerCase() !== NO_FLAVOR.toLowerCase()) {
      flavor = matchFlavor(rawFlavor, flavors);
      if (!flavor) {
        unknown = true;
        unknownCount++;
        unknownNames.add(rawFlavor);
      }
    }
    rows.push({ line, chewed_at: new Date(ms).toISOString(), note, flavor, ...(unknown ? { unknownFlavor: true as const } : {}) });
  });
  return { rows, problems, notesShortened, unknownFlavors: { count: unknownCount, names: [...unknownNames] } };
}

/** Split rows into new ones and duplicates (exact same instant as an existing piece or an earlier row). */
export function planImport(rows: ImportRow[], existing: Iterable<number>): { toInsert: ImportRow[]; duplicates: number } {
  const seen = new Set(existing);
  const toInsert: ImportRow[] = [];
  let duplicates = 0;
  for (const r of rows) {
    const ms = Date.parse(r.chewed_at);
    if (seen.has(ms)) duplicates++;
    else {
      seen.add(ms);
      toInsert.push(r);
    }
  }
  return { toInsert, duplicates };
}

function escape(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(pieces: readonly { chewed_at: string; note: string | null; flavor?: string | null }[]): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const lines = ['date,time,flavor,note,iso'];
  const sorted = [...pieces].sort((a, b) => toMs(a.chewed_at) - toMs(b.chewed_at));
  for (const p of sorted) {
    const ms = toMs(p.chewed_at);
    const z = zonedParts(ms, TIME_ZONE);
    lines.push(
      [dateKey(ms, TIME_ZONE), `${pad(z.hour)}:${pad(z.minute)}`, escape(p.flavor ?? ''), escape(p.note ?? ''), new Date(ms).toISOString()].join(','),
    );
  }
  return lines.join('\n') + '\n';
}
