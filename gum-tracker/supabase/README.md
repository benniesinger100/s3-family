# supabase/

- `migrations/`: everything in schema `gum` (tables, RLS, grants, rate limit). Apply with `npm run db:apply`
  (not `supabase db push`: the project is shared with S³). The Realtime file changes a project-wide
  publication and only runs with `--include-project-wide`.
- `functions/gum/`: the one Edge Function (`/log`, `/summary`, `/undo`). `handler.ts` is pure and unit-tested;
  `store.ts` talks to PostgREST with `fetch` (no npm dependencies); `index.ts` wires them to `Deno.serve`.
- `functions/_shared/stats.ts`: GENERATED copy of `packages/stats/src/stats.ts` (`npm run sync:stats`).
- `templates/`: the sign-in email (shows a one-time code, so the iPhone app can sign in without a link).
- `config.jsonc`: local development settings only. Production auth settings are applied with
  `scripts/configure-auth.mjs` or in the dashboard (see the main README).
- `functions/.env` holds local secrets and is git-ignored.
