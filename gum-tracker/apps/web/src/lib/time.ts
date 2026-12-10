import { TIME_ZONE, parseInstant, zonedParts } from '@gum/stats';

const pad = (n: number) => String(n).padStart(2, '0');

/** Epoch ms → "YYYY-MM-DDTHH:mm" in Toronto time, for <input type="datetime-local">. */
export function toLocalInput(ms: number): string {
  const p = zonedParts(ms, TIME_ZONE);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** "YYYY-MM-DDTHH:mm" (Toronto wall time) → epoch ms, or NaN. */
export function fromLocalInput(value: string): number {
  return parseInstant(value, TIME_ZONE);
}

/** "1:05:09" under a day, then "2d 3h 4m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  return `${h}:${pad(m)}:${pad(sec)}`;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return String(e);
}
