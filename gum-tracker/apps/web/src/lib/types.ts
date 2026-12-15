import type { PieceSource } from '@gum/stats';

export interface Piece {
  id: string;
  chewed_at: string;
  note: string | null;
  /** How it was added: tap (New piece / Shortcut), backfill (Add past pieces) or import (CSV). */
  source?: PieceSource;
  /** Gum flavour; null for pieces from before flavours ("No flavour"). */
  flavor?: string | null;
  created_at?: string;
  /** True while the piece is only in the offline outbox. */
  pending?: boolean;
}

/** A piece waiting in IndexedDB to be sent to Supabase. */
export interface OutboxItem {
  id: string;
  user_id: string;
  chewed_at: string;
  note: string | null;
  /** Missing on items queued by an older version of the app: those were taps. */
  source?: PieceSource;
  /** Missing on items queued before flavours: saved without one. */
  flavor?: string | null;
  queued_at: string;
}
