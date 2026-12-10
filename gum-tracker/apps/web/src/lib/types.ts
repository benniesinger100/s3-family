export interface Piece {
  id: string;
  chewed_at: string;
  note: string | null;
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
  queued_at: string;
}
