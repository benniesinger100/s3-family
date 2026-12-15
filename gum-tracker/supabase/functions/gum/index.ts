// Gum Tracker API: POST /log, GET /summary, GET /widget, POST /undo
// POST /log takes an optional {"flavor": "Peppermint"} (one of gum.settings.flavors).
//
// Auth: "Authorization: Bearer <GUM_API_TOKEN>" (a personal token, not a
// Supabase JWT, so this function is deployed with verify_jwt = false).
// Data access uses the project's secret (service role) key, scoped to GUM_OWNER_USER_ID.
// No npm dependencies: the database is reached through PostgREST with fetch.
//
// Secrets (supabase secrets set …), all prefixed GUM_ so they can't clash with
// other functions' secrets in a shared project:
//   GUM_API_TOKEN         long random token (scripts/rotate-token.sh)
//   GUM_OWNER_USER_ID     your auth.users id (shown in the dashboard under "Phone setup")
//   GUM_DASHBOARD_ORIGIN  e.g. https://gum-tracker.vercel.app (comma-separate several)

import { createHandler } from './handler.ts';
import { createRestStore } from './store.ts';

function secretKey(): string {
  // New-style projects expose secret keys as JSON; older ones as SUPABASE_SERVICE_ROLE_KEY.
  const json = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (json) {
    try {
      const keys = JSON.parse(json) as Record<string, string>;
      const key = keys.default ?? Object.values(keys)[0];
      if (key) return key;
    } catch {
      // fall through to the single-key variables
    }
  }
  const key = Deno.env.get('SUPABASE_SECRET_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!key) throw new Error('No Supabase secret/service key in the environment');
  return key;
}

const handler = createHandler({
  store: createRestStore(Deno.env.get('SUPABASE_URL')!, secretKey()),
  apiToken: Deno.env.get('GUM_API_TOKEN'),
  ownerUserId: Deno.env.get('GUM_OWNER_USER_ID'),
  allowedOrigins: (Deno.env.get('GUM_DASHBOARD_ORIGIN') ?? '').split(','),
  rateLimitPerMinute: 30,
});

Deno.serve(handler);
