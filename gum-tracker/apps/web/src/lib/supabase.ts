import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isConfigured = Boolean(url && key);

/** All Gum Tracker tables live in their own Postgres schema (see supabase/migrations). */
export const DB_SCHEMA = 'gum';

export const supabase = createClient(url ?? 'http://localhost', key ?? 'missing-key', {
  db: { schema: DB_SCHEMA },
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    // Implicit flow: the email link works even when opened in a different
    // browser than the one that requested it (e.g. Mail → Safari).
    flowType: 'implicit',
  },
});

/** The phone API endpoint, shown in "Phone setup". */
export const functionUrl = url ? `${url}/functions/v1/gum` : '';
