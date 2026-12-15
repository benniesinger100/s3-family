# Gum Tracker

A personal tool for cutting back on chewing gum. Tap once on your iPhone to log a piece, glance at a widget for today's count and the time since your last piece, and use the dashboard for history and trends. Built for exactly one user (you).

<p>
  <img src="docs/dashboard.png" width="260" alt="Dashboard: timer since last piece, the Peppermint (dark blue) / Wintermint (powder blue) switch right above the light-blue New piece button with the blue gum stick, today 6 of 8, trends">
  <img src="docs/dashboard-trends.png" width="260" alt="Dashboard further down: pieces per day for 14 days stacked by flavour (dark blue Peppermint, powder blue Wintermint, slate No flavour) with a legend and a dashed limit line, time of day, history with P and W flavour badges">
</p>

The dashboard is always dark, in the app icon's colours: deep navy, the gum's vibrant blue and its frost light blue, with coral for going over your limit and for short gaps. Each [flavour](#flavours) has its own colour: dark blue Peppermint, powder blue Wintermint.
<img src="docs/widget-preview.png" width="520" alt="Scriptable widget preview in light and dark: small (one over the limit in coral, one offline with a Stale mark), medium with the 7-day average and today's split by flavour, and large with today's count and split, a 14-day bar chart with a dashed limit line, the time-of-day strip and the most recent pieces">

*Widget preview rendered from `widgets/gum-widget.js` with sample data and a mock of Scriptable's API (`npm run widget:preview`); on the phone it uses the iOS system rounded font.*

---

## Contents

- [How it fits together](#how-it-fits-together)
- [Short gaps](#short-gaps)
- [Flavours](#flavours)
- [Repository layout](#repository-layout)
- [Local development](#local-development)
- [Deploy](#deploy)
- [Disabling public sign-ups](#disabling-public-sign-ups)
- [Rotating the API token](#rotating-the-api-token)
- [iPhone setup, step by step](#iphone-setup-step-by-step)
- [API reference](#api-reference)
- [Troubleshooting](#troubleshooting)
- [Security notes](#security-notes)
- [Phone setup in 10 minutes](#phone-setup-in-10-minutes)

## How it fits together

Gum Tracker lives in `gum-tracker/` inside the S³ repository and shares S³'s Supabase project, but it is fully isolated from S³. Everything it owns is in its own Postgres schema, `gum`. It never reads or changes anything in `public` (S³'s `items` table, its policies, the `notify-moms` function).

```
 iPhone                                    Supabase (shared with S³)
 ┌──────────────────────┐  POST /log      ┌────────────────────────────┐
 │ Shortcuts Peppermint │ ──────────────▶ │ Edge Function "gum"        │
 │ and Wintermint (in a │  POST /undo     │  · Bearer GUM_API_TOKEN    │
 │ widget, Back Tap)    │                 │    (constant-time compare) │
 ├──────────────────────┤  GET /widget    │  · 30 req/min rate limit   │
 │ Scriptable widget    │ ──────────────▶ │  · service role, scoped to │
 └──────────────────────┘                 │    GUM_OWNER_USER_ID       │
                                          └─────────────┬──────────────┘
 ┌──────────────────────┐  supabase-js    ┌─────────────▼──────────────┐
 │ Dashboard PWA        │ ◀─────────────▶ │ schema gum (RLS on all):   │
 │ (Vercel, your login) │  + Realtime     │ pieces, settings,          │
 └──────────────────────┘                 │ rate_limits                │
                                          └────────────────────────────┘
```

- **Phone (Shortcuts + Scriptable)** holds no Supabase keys, only your personal API token. The Edge Function checks it, then reads and writes with the service role, always scoped to `GUM_OWNER_USER_ID`. It selects schema `gum` on every request with PostgREST's `Accept-Profile` / `Content-Profile` headers.
- **Dashboard** signs you in from your email (Supabase Auth): paste the sign-in link into the app, or type the code if your email template has one. It talks to Postgres directly under Row Level Security, through a supabase-js client created with `db: { schema: 'gum' }`. Realtime pushes pieces logged from the Shortcut onto the screen without a refresh. It works offline: new pieces queue in IndexedDB and sync when you are back online.
- **Isolation:**
  - **Privileges:** anon has no privileges on schema `gum` at all. Signed-in users get only the four operations the RLS policies need on `gum.pieces` and `gum.settings`. The Edge Function (service role) is the only thing that can touch `gum.rate_limits`.
  - **Secrets:** they're all prefixed `GUM_`.
  - **Migration history:** migrations are tracked in `gum.schema_migrations`, never in the shared migration table.
- **All "day" logic uses America/Toronto.** Timestamps are stored as `timestamptz` and converted with the IANA zone, so days with a DST change (23 or 25 hours long) count correctly.
- **Stats** (today's count, 7-day averages, gaps, short gaps, counts by flavour, busiest hour) live in one pure TypeScript module, `packages/stats`. The function and the dashboard use the same code, and its unit tests cover Toronto day boundaries, both DST changes, empty data, gaps, and short gaps across midnight, DST, backfills and edits.

## Short gaps

A **short gap** is when a piece starts less than **N minutes** after the previous piece, across midnight too. N is **Short gap under** on the dashboard, next to the daily limit (`gum.settings.quick_repeat_minutes`, 30 by default, 5–240 in steps of 5).

- **Calculated, never stored.** Everything comes from the pieces' timestamps in `packages/stats`, so editing or deleting a piece recalculates every flag and count at once.
- **Only tapped pieces count.** Each piece has a `source`: `tap` (the New piece button, or a plain `POST /log`), `backfill` (**Add past pieces**, or `/log` with a `chewed_at` more than 2 minutes from now or a `count` above 1) or `import` (CSV import). A gap where either piece is a backfill or import is ignored, because those are spaced a minute apart on purpose. Gaps are always between consecutive pieces, so a backfilled piece between two taps also breaks that pair. Pieces from before this feature were marked `backfill` if they were saved more than 15 minutes after their time, otherwise `tap`.
- **New piece button:** while less than N minutes have passed since your last piece, it is red and shows "30-min mark in 18:24", counting down every second. It still logs: it's a warning, not a lock. At the mark it goes back to normal. The big timer above it always shows the time since your last piece.
- **History:** a piece followed by another less than N minutes later gets a red dot and the gap, e.g. "next +12m"; the edit screen says so too. Day headers read "6 pieces · 2 short gaps". A gap belongs to the day of the later piece.
- **Trends:** "Short gaps today", and "Shortest gap today" next to "Longest gap today" (tapped pieces only, including the gap from yesterday's last piece; "–" until there is one).
- **14-day chart:** a small red number under each day with short gaps (also in **Show as table**).
- **Widget and API:** see below. On the phone the countdown runs on its own; iOS redraws the widget shortly after the mark, so if it's late you may briefly see the countdown at 0:00 counting up.

## Flavours

Each piece can have a flavour. You start with **Peppermint** and **Wintermint**.

- **Data.** `gum.pieces.flavor` is the flavour's name (text, may be empty). `gum.settings.flavors` is the list to pick from, in order (`{Peppermint,Wintermint}` by default), and `gum.settings.last_flavor` is the one picked last; it must be in the list. Pieces from before flavours have none and show as **No flavour** until you edit them.
- **New piece:** the switch right above the button picks the flavour saved with each tap. Your pick is saved as `last_flavor`, so your other devices and a plain `POST /log` use it too. It works offline: queued pieces keep their flavour, and the pick syncs when you're back online. With three or more flavours, the switch becomes a row of buttons that wraps.
- **Add past pieces** has its own picker, which starts on the switch's flavour; picking there doesn't change the switch. The **edit screen** shows the piece's flavour by name and can change it, including back to **No flavour**.
- **History:** each piece has a small badge, a dark blue **P** or a powder blue **W** (a dashed ring for no flavour). Day headers read "6 pieces · 4 Peppermint · 2 Wintermint · 2 short gaps"; days where no piece has a flavour read as before.
- **Trends:** "Today by flavour" counts today's pieces per flavour, with a split bar. **By flavour** is a small table with, for each flavour, the average **time until the next piece** (today and over the last 14 days) and **pieces per day** (over the same last 7 full days as the 7-day average, so the flavours add up to it). The 14-day chart stacks each day by flavour (Peppermint at the bottom, then Wintermint, then No flavour), with a legend. The dashed limit line and the red short-gap numbers stay. Days over the limit rise above the line, and the count over today's and the busiest day's column turns coral when over. **Show as table** lists each day's flavours.
- **Time until next piece** is how long a piece lasted before you took the next one: the gap from each piece to the next piece (of any flavour) counts for the earlier piece's flavour. Like short gaps, it uses tapped pieces only, since backfilled times are rough. Only gaps within one day count: the overnight gap after the day's last piece is sleep, not chewing, so today's last piece has no figure yet. For example, Peppermint at 8:00 and Wintermint at 9:30 make 1h 30m for Peppermint.
- **Phone:** the **Peppermint** and **Wintermint** Shortcuts each log their flavour ([setup](#4-shortcuts)), and the medium and large widgets show today's split.
- **API:** `POST /log` takes an optional `flavor` in any case, e.g. `{"flavor": "wintermint"}`. It must be in your list, otherwise the answer is a `400` that names the choices. Without one, it uses `last_flavor`. A tap that names its flavour also becomes `last_flavor`; back-dated or batched pieces don't change it. The message names the flavour: `Logged Wintermint. 4 today (4 left).` `GET /summary` and `GET /widget` add today's and the 14-day counts by flavour, the per-flavour figures (`flavor_stats`) and `last_flavor` ([reference](#api-reference)).
- **CSV:** export and import have a `flavor` column. Import still accepts files without it.

**Adding a flavour.** In the Supabase SQL editor (the S³ project), run:

```sql
update gum.settings set flavors = array_append(flavors, 'Spearmint');
```

It shows up on the dashboard after a reload, and in the API and the widget straight away; then make a Shortcut for it like the other two. You can have up to 12 flavours of up to 40 characters each. The first four get dark blue, powder blue, amber and purple; any after that are grey. To drop one from the list, run the statement below. Its pieces keep the name and show in grey. If it was the current flavour, the first in the list takes over.

```sql
update gum.settings
set flavors = array_remove(flavors, 'Spearmint'),
    last_flavor = nullif(last_flavor, 'Spearmint');
```

## Repository layout

All paths below are relative to `gum-tracker/`. Run every command from there unless a step says otherwise.

```
apps/web/            React + Vite + TypeScript PWA (the dashboard); vercel.json lives here
  icons-src/         gum-stick.svg, the app icon master (drawn by scripts/draw-icon.mjs, which
                     also draws src/assets/gum-mark.svg, the same stick used inside the app)
  public/icons/      generated icons, versioned (…-v2…) so phones fetch new artwork
packages/stats/      shared stats and time-zone math, with unit tests
supabase/
  migrations/        schema gum: tables, RLS, grants, rate limit; Realtime in its own file
  functions/gum/     the Edge Function (handler.ts and store.ts are unit-tested)
  functions/_shared/ generated copy of packages/stats (npm run sync:stats)
  templates/         sign-in email with a one-time code
widgets/             gum-widget.js, the Scriptable widget
  preview/           a mock of Scriptable's API that renders the widget in Chromium (previews + checks)
scripts/             deploy and check scripts (see Deploy)
docs/                screenshots (synthetic test data)
.env.example         every setting, where it lives, what it is for
```

## Local development

Needs Node 20+, Docker and the [Supabase CLI](https://supabase.com/docs/guides/cli).

```bash
npm ci
supabase start                       # local Postgres, Auth, Realtime, Mailpit; applies the migrations
supabase status                      # shows the API URL and the publishable (anon) key
cp apps/web/.env.example apps/web/.env.local   # paste those two values in
npm run dev                          # dashboard on http://127.0.0.1:5173
```

The local `supabase/config.jsonc` already exposes schema `gum` to the API. Sign in on the local dashboard; the email arrives in Mailpit at http://127.0.0.1:54324. Then copy your user ID from **Phone setup & account** and create a local token:

```bash
scripts/rotate-token.sh --local --owner <your-user-id> --origin http://127.0.0.1:5173
supabase functions serve --env-file supabase/functions/.env   # API on http://127.0.0.1:54321/functions/v1/gum
```

Checks:

```bash
npm test             # stats, Edge Function handler + store, CSV tests, and a check that _shared/stats.ts is in sync
npm run typecheck
npm run build        # production build of the PWA into apps/web/dist
npm run e2e          # sign-in, short gaps and flavours in Chromium against a mocked Supabase (no project, no email)
npm run widget:preview   # runs the Scriptable widget in Chromium: every size, light and dark, checked
```

`npm run e2e` builds the dashboard into `apps/web/dist-e2e`, serves it, and drives it in a real browser at 390px: the sign-in screen, then short gaps with a frozen clock (the red button and its countdown to the second, flags, day headers, the chart, edits and deletes recalculating, the setting, and backfills not counting), then flavours (the switch and `last_flavor` across devices and offline, badges and day headers, the edit screen and **Add past pieces**, today's split, the stacked chart with its legend, tooltip and table, the CSV column, and a third flavour). `E2E_SHOTS=<dir> node apps/web/e2e/shortgaps.e2e.mjs` (or `flavors.e2e.mjs`) also saves screenshots. It needs Playwright with Chromium, installed locally or globally: `npm i -g playwright && npx playwright install chromium`.

**Changing the app icon.** Edit `apps/web/scripts/draw-icon.mjs`, bump `V` in `apps/web/scripts/gen-icons.mjs`, and run `npm run icons -w @gum/web` (needs Playwright with Chromium). It redraws `icons-src/gum-stick.svg` and the in-app mark `src/assets/gum-mark.svg`, and writes the favicon, the 180px Apple touch icon, the 192 and 512 PWA icons, and a maskable 512 whose artwork it shrinks into the 40% safe-zone circle. Then point `index.html` and the manifest in `vite.config.ts` at the new file names and delete the old ones.

If you edit `packages/stats/src/stats.ts`, run `npm run sync:stats`. `npm test` fails if the function's copy is out of date.

**Widget previews.** `npm run widget:preview` runs `widgets/gum-widget.js` against a mock of Scriptable's API (`widgets/preview/scriptable-mock.js`) in Chromium, using sample data. It renders the small, medium and large widgets in light and dark mode into `widgets/preview/out/`, plus an over-the-limit version, the red short-gap countdown, the offline **Stale** version (from the widget's own cache, with the network down) and the fallback for an older function without `GET /widget`. It checks each one: no script errors, one request, nothing outside the widget's padding, no clipped or overlapping text, and the tap target. Add `-- --sheet docs/widget-preview.png` to redraw the README image. To try it against the deployed function, run it with your token; the token stays in Node and never enters the page:

```bash
GUM_API_URL=https://<ref>.supabase.co/functions/v1/gum GUM_API_TOKEN_FILE=<file with the token> \
  npm run widget:preview -- --live
```

The mock lays the widget out with flexbox, close to iOS but not identical (fonts in particular), so check new layouts on the phone too.

<a id="deploy"></a>

## Deploy (first time, into the S³ project)

You need the [Supabase CLI](https://supabase.com/docs/guides/cli), the [Vercel CLI](https://vercel.com/docs/cli) (`npm i -g vercel`), and two tokens:
- a Supabase [personal access token](https://supabase.com/dashboard/account/tokens) for the account that owns S³;
- a [Vercel token](https://vercel.com/account/tokens).

Keep them out of your shell history: `read -rs SUPABASE_ACCESS_TOKEN; export SUPABASE_ACCESS_TOKEN`, and the same for `VERCEL_TOKEN`.

**Cost:** $0. Gum Tracker adds no Supabase project (it uses S³'s), and the dashboard is a separate project on Vercel's Hobby plan.

**Why not `supabase db push`?** In a shared project, the CLI's migration history belongs to S³, and `db push` needs a direct Postgres connection. `npm run db:apply` uses the Management API over HTTPS and keeps Gum's history in `gum.schema_migrations`. It also refuses any migration with a statement outside schema `gum`.

1. **Link and take a baseline of S³.** The check is read-only and saves a fingerprint: `items`' columns, constraints, triggers, RLS policies and grants, its Realtime membership, and the `notify-moms` function version.
   ```bash
   supabase link --project-ref <s3-project-ref>       # press Enter at the DB password prompt; it is not needed
   npm run check:s3 -- --save s3-before.json --anon-key <publishable key>
   ```
2. **Create schema `gum`:** `npm run db:apply`. This creates the tables, RLS, grants and rate-limit function, all inside `gum`. It skips the Realtime migration, which changes a project-wide object.
3. **Project-wide settings.** Review each one first; every command shows old → new and asks before applying.
   - **Expose `gum` to the Data API:** `npm run db:expose`. This appends `gum` to the existing list and keeps `public` first, so S³ is unaffected.

     > **Run this only after step 2.** PostgREST fails to load if an exposed schema doesn't exist, which would take S³'s API down too.
   - **Realtime:** `npm run db:apply -- --include-project-wide`. This adds `gum.pieces` to the `supabase_realtime` publication. Tables already in it, such as S³'s `items`, are untouched.
   - **Sign-in:** `npm run auth:configure -- --site-url https://<gum-app>.vercel.app`. This sets the site URL, the redirect URL and the one-time-code email template. Do it once you know the dashboard URL (step 4).

     > **Free plan:** while the project uses Supabase's built-in email sender, Supabase refuses template changes, and the script says so without changing anything. Rerun it with `--skip-templates`. The sign-in email then carries a link instead of a code, and you [paste that link into the app](#2-sign-in). To get the code email instead, add custom SMTP first.
4. **Create the Vercel project and deploy the dashboard.**
   1. Create a **new** Hobby project, e.g. `gum-tracker`: framework Other, **Root Directory `gum-tracker/apps/web`**. `apps/web/vercel.json` installs and builds from `gum-tracker/` and sets the security headers.
   2. Add two Production environment variables:
      - `VITE_SUPABASE_URL` = `https://<s3-project-ref>.supabase.co`
      - `VITE_SUPABASE_ANON_KEY` = the project's publishable key
   3. Deploy from the **repository root**, so the root-directory setting applies. Use the project IDs from env vars rather than `vercel link`, so no `.vercel/` folder or `.gitignore` change lands in S³'s files:
      ```bash
      export VERCEL_ORG_ID=<team or user id> VERCEL_PROJECT_ID=<gum project id>
      npm run deploy:web          # cd .. && vercel deploy --prod
      ```
   4. Optionally, connect the Git repository in the Vercel project's settings for automatic deploys.
5. **Create your account and close sign-ups.** No email is sent:
   ```bash
   node scripts/create-owner.mjs --email you@example.com   # prints GUM_OWNER_USER_ID=...
   npm run auth:configure -- --disable-signup
   ```
6. **Set the function's secrets.** This generates your API token and sets `GUM_API_TOKEN`, `GUM_OWNER_USER_ID` and `GUM_DASHBOARD_ORIGIN`, and nothing else. It prints the token once, so put it in your password manager.
   ```bash
   scripts/rotate-token.sh --owner <GUM_OWNER_USER_ID> --origin https://<gum-app>.vercel.app --copy
   ```
7. **Deploy the Edge Function:** `npm run deploy:function`. This syncs the stats module, then runs `supabase functions deploy gum --no-verify-jwt --use-api`. JWT verification is off because the function does its own token check. Only the function named `gum` is deployed.
8. **Verify.** The two test scripts print PASS/FAIL per check and clean up after themselves:
   ```bash
   export FUNCTION_URL=https://<s3-project-ref>.supabase.co/functions/v1/gum
   export SUPABASE_URL=https://<s3-project-ref>.supabase.co SUPABASE_ANON_KEY=<publishable key>
   read -rs GUM_API_TOKEN; export GUM_API_TOKEN
   scripts/smoke-test.sh   # summary, widget, log, undo, bad token -> 401, future time -> 400, ...
   scripts/rls-check.sh    # anon is refused on every table and function in schema gum
   npm run check:s3 -- --compare s3-before.json --anon-key <publishable key>   # S³ unchanged and still served
   ```

Later deploys:
- **Dashboard:** `npm run deploy:web`, or push with Git connected.
- **Function:** `npm run deploy:function`.
- **New migrations:** `npm run db:apply`.

### Email delivery

Supabase's built-in email sender is meant for testing. It only delivers to members of your Supabase organization (you, as the owner, are one) and has a low hourly limit. That is enough for a single user who signs in rarely, because sessions persist. For anything more, add custom SMTP under **Authentication > Emails > SMTP Settings**.

## Disabling public sign-ups

Do this once your own account exists (step 5 above). Either:

```bash
npm run auth:configure -- --disable-signup
```

or, in the Supabase dashboard: **Authentication > Sign In / Providers > User Signups**, turn off **Allow new users to sign up**.

Your existing account keeps working. Anyone else who asks for a code gets "That email has no account here. Gum Tracker is single-user." Even with sign-ups open, RLS means other accounts could never see your data. Sign-ups don't need to be open to create or recreate your account: `node scripts/create-owner.mjs --email …` works with them off. S³ doesn't use Supabase sign-in, so this switch doesn't affect it.

For local development, `supabase/config.jsonc` has the same switch: `auth.enable_signup`.

## Rotating the API token

```bash
scripts/rotate-token.sh --copy      # or: npm run token:rotate -- --copy
```

This generates a new 256-bit token (`gum_` + 64 hex characters) and sets it as `GUM_API_TOKEN`. The secret is passed to the CLI through a private temp file, never on the command line. The old token stops working right away and no redeploy is needed. Afterwards, update the phone:

1. **Scriptable:** run the **Gum** script > **Change URL or token** > paste the new token.
2. **Shortcuts:** in each of the three shortcuts, edit the `Authorization` header to `Bearer <new token>`.

Other options: `--print-only` prints a token and changes nothing; `--local` writes it to `supabase/functions/.env`; `--project-ref` targets an unlinked project; `--yes` skips the confirmation. Rotate whenever you think the token may have leaked, for example if you lose your phone or share a shortcut by mistake.

## iPhone setup, step by step

You need three values. All except the token are shown on the dashboard under **Phone setup & account**:

| Value | Example |
|---|---|
| API URL | `https://<project-ref>.supabase.co/functions/v1/gum` |
| API token | `gum_3f9c…` (from `rotate-token.sh`; never shown on the dashboard) |
| Dashboard URL | `https://gum-tracker.vercel.app` |

**Getting the token onto the phone.** Save it in your password manager (the Passwords app syncs through iCloud Keychain), or run `rotate-token.sh --copy` on a Mac and paste on the iPhone with Universal Clipboard. Don't email or message it to yourself.

### 1. Install the dashboard

1. In **Safari**, open the dashboard URL.
2. Tap **Share** > **Add to Home Screen**. Keep **Open as Web App** on, then tap **Add**.
3. Open **Gum** from the Home Screen.

The icon is a blue stick of gum sliding out of its wrapper. iOS copies the icon when you add the app and never refreshes it, so after an icon change, delete **Gum** from the Home Screen and add it again. Deleting it also clears its sign-in, so first check the dashboard isn't showing **Offline · N waiting**, then sign in again after re-adding.

### 2. Sign in

1. Enter your email and tap **Email me a link**.
2. In **Mail**, touch and hold the **Sign in** link and tap **Copy Link**. Don't tap the link itself: it would open Safari, whose login is separate from the Home Screen app's, and it would use the link up.
3. Back in Gum, tap **Paste link** (or paste into the box). The app reads the token out of the link and signs you in. If your email has a code instead (custom SMTP and the code template), type it in the code box.

You stay signed in from then on. If iOS reloads the app while you're in Mail, it comes back on the paste screen, so don't tap **Email me a link** again: each new email replaces the previous link. Links wrapped by mail security scanners (such as Outlook Safe Links) work too.

If the app says the link was already used or has expired, tap **Send again** and copy the new link without opening it. Links expire after an hour. Supabase's built-in sender only sends 2 emails an hour, so if you already have a recent email, tap **I already have a link or code** on the first screen instead of sending another.

(Optional: sign in once in Safari too, by tapping the link in a separate email, because tapping the Scriptable widget opens the dashboard in Safari.)

### 3. Scriptable widget

1. Install **Scriptable** (free) from the App Store.
2. In the Gum app, open **Phone setup & account** and tap **Copy widget script**.
   - Alternative: save `widgets/gum-widget.js` to **iCloud Drive > Scriptable** from a Mac.
3. Open Scriptable, tap **+**, and paste. Tap the title, rename the script to **Gum**, then tap **Done**.
4. Tap ▶ to run it. When asked, paste the **API URL** and the **API token**, plus the **Dashboard URL** (optional, so that tapping the widget opens it). The script tests the connection and says **Connected** with today's count. The values are saved in the iOS Keychain.
5. Run it again at any time to preview the widget, change the URL or token, or forget them.

What it shows:
- **Small widget:** today's count against your limit ("3 / 8") with a progress bar, and a timer since your last piece that ticks every second without a refresh. It turns coral when you're over your limit.
- **Short gaps:** until N minutes (your [short gap](#short-gaps) time) have passed since your last piece, the timer is replaced by a red countdown, "30-min mark in 9:29". After the mark it's the normal timer again.
- **Medium widget:** adds your 7-day daily average, the change against the 7 days before, today's split by flavour ("● Peppermint 4", "● Wintermint 2") and today's short gaps.
- **Large widget:** a small version of the dashboard. At the top, today's count and bar with today's split by flavour under it, and on the right today's short gaps and the time since your last piece ("1 hr, 5 min"), which counts up live (or the red countdown). Then the last 14 days as bars, with a dashed line at your limit, today in solid blue and days over the limit in coral, and each day's short gaps as a small red number under its letter. Below that, the time-of-day strip for the last 30 days (darker means more pieces at that hour), and your 3 most recent pieces with their time and note.
- **Colours:** the dashboard's navy, blue and coral in dark mode, and a light version in light mode. It follows the phone's appearance. Each flavour has a coloured dot next to its name, dark blue for Peppermint and powder blue for Wintermint, as on the dashboard. With three or more flavours today, the split uses first letters (e.g. "5 P · 3 W · 1 none").
- **Refresh and offline:** it refreshes about every 15 minutes, just after midnight Toronto time, and just after the N-minute mark. If it can't reach the API, it shows the last good data with a **Stale** mark.

### 4. Shortcuts

Create these in the **Shortcuts** app. **Peppermint** and **Wintermint** each log a piece of that flavour; **Log gum with note** and **Undo gum** are optional. Build "Peppermint" first, then duplicate it to make the others: touch and hold > **Duplicate**, then rename and edit.

> **Already have a "Log gum" shortcut?** It keeps working. It sends no flavour, so it logs the flavour you picked last, on the dashboard's switch or with one of the shortcuts below. Keep it (for Back Tap, say) or delete it.

#### "Peppermint"

1. Tap **+** to create a shortcut. Tap its name at the top, choose **Rename**, and type `Peppermint`.
2. Add the action **Get Contents of URL**:
   - **URL:** your API URL followed by `/log`, i.e. `https://<project-ref>.supabase.co/functions/v1/gum/log`
   - Tap the **›** arrow on the action to show its options.
   - **Method:** `POST`
   - **Headers:** tap **Add new header**. Set **Key** to `Authorization` and **Text** to `Bearer ` followed by your token. There's a space after `Bearer`.
   - **Request Body:** `JSON`. Tap **Add new field** > **Text**. Set **Key** to `flavor` and **Text** to `Peppermint`. This sends `{"flavor": "Peppermint"}`: one Peppermint piece, now. Case doesn't matter, but the spelling must match a flavour in your list.
3. Add **Get Dictionary Value**. It reads *Get Value for Key in Contents of URL*. Tap **Key** and type `message`.
4. Add **Show Notification**. Replace the "Hello World!" text with the **Dictionary Value** variable, from the bar above the keyboard.
5. Optional: tap the shortcut's icon at the top (or its name > **Choose Icon**) and pick dark blue, to match Peppermint on the dashboard.
6. Tap **Done**, then tap the shortcut once to try it. iOS asks whether it may connect to `<project-ref>.supabase.co`; choose **Always Allow**. You'll see a notification like:

   > Logged Peppermint. 3 today (5 left).

   Over your limit it reads `Logged Peppermint. 10 today (2 over your limit of 8).` A misspelt flavour logs nothing and says so: `Unknown flavour "Pepermint". Use one of: Peppermint, Wintermint.`

Every response has a human-readable `message`, including errors, so problems also show up in the notification (for example `Invalid token.`). To build your own text instead, use **Get Dictionary Value** on `today_count` and `remaining`.

#### "Wintermint"

1. Duplicate "Peppermint" and rename it `Wintermint`.
2. In **Get Contents of URL**, under **Request Body**, change the `flavor` field's text to `Wintermint`.
3. Optional: make its icon light blue, to match Wintermint's powder blue.

The notification reads `Logged Wintermint. 4 today (4 left).` Each of the two also makes its flavour the current one, so the dashboard's switch follows.

#### "Log gum with note"

1. Duplicate "Peppermint" and rename it `Log gum with note`.
2. Add **Ask for Input** at the top: input type **Text**, prompt `Note`.
3. In **Get Contents of URL**, under **Request Body** (JSON), tap **Add new field** > **Text**. Set **Key** to `note` and **Value** to the **Provided Input** variable. Notes can be up to 140 characters.
4. Delete the `flavor` field to log the flavour you picked last, or keep it to always log Peppermint.
5. Keep **Get Dictionary Value** (`message`) and **Show Notification** as they are.

Optional extra body fields: `count` (Number, 1–10 pieces, logged one minute apart) and `chewed_at` (an ISO time, for back-dating; future times are rejected).

#### "Undo gum"

1. Duplicate "Peppermint" and rename it `Undo gum`.
2. Change the URL to end in `/undo` instead of `/log`. Undo ignores the body, so you can delete the `flavor` field.

Undo removes the most recent piece logged in the last 10 minutes, and the notification confirms it, for example `Removed the 3:42 PM Peppermint piece. 2 today (6 left).` If there's nothing that recent, it says so and changes nothing.

#### Put both in a "Gum" folder

1. In Shortcuts, go back to the list of folders: tap **Shortcuts** at the top left until you see **All Shortcuts** and your folders.
2. Tap the **New Folder** button (a folder with a **+**). Name it `Gum`, pick an icon, and tap **Add**.
3. Open **All Shortcuts**. Touch and hold **Peppermint**, tap **Move**, and pick **Gum**. Do the same for **Wintermint**.
4. Open **Gum** and drag **Peppermint** before **Wintermint**. The widget shows them in this order.

Leave **Log gum with note** and **Undo gum** outside the folder, so the widget shows just the two flavour buttons. A medium widget fits four, so you can move them in too if you like.

> **Don't share these shortcuts.** They contain your token. If you do share one by mistake, [rotate the token](#rotating-the-api-token).

Siri works automatically: say "Peppermint" or "Wintermint".

### 5. Home Screen widgets

1. Touch and hold an empty area of the Home Screen, then tap **Edit** > **Add Widget**.
2. **Gum buttons:** choose **Shortcuts**, swipe to the **medium** size (the one with four shortcuts), and tap **Add Widget**. While the icons jiggle, tap the widget and set **Folder** to **Gum**. It now shows **Peppermint** and **Wintermint** side by side. Tapping one runs it in place, without opening any app, and the notification confirms the log.
3. **Glance widget:** **Edit** > **Add Widget** > **Scriptable**, small, medium or large (or several), then **Add Widget**. Tap the widget and set **Script** to **Gum**. Leave **When Interacting** as it is: the script sets its own tap target, the dashboard. The medium and large sizes show today's split by flavour.
4. Optional, Lock Screen: customise the Lock Screen, add a Scriptable widget (rectangular, circular or inline) and pick **Gum**.

### 6. Back Tap and the Action Button (optional)

- **Back Tap:** **Settings > Accessibility > Touch > Back Tap > Double Tap** (or Triple Tap). Scroll to **Shortcuts** and pick **Peppermint** or **Wintermint**, or **Log gum** if you kept it, to log whichever flavour you picked last. A double tap on the back of the phone now logs a piece.
- **Action Button** (iPhone 15 Pro and later): **Settings > Action Button**, swipe to **Shortcut**, tap **Choose a Shortcut** and pick one of the same.

### 7. Import your old tracker's CSV

1. Save the old export to the Files app.
2. In the Gum app, scroll to **Your data** and tap **Import CSV**. Pick the file.

The header is `date,time,flavor,note,iso`; the `flavor` and `note` columns are optional, so the old tracker's `date,time,note,iso` works as is (those pieces get no flavour). Each row's time comes from the `iso` column; if `iso` is empty, `date` + `time` are read as Toronto time. A flavour is matched to your list in any case; an empty cell means no flavour. A preview shows how many pieces will be added, how many are duplicates (an exact timestamp you already have), any rows that couldn't be read, and any flavours that aren't in your list (those pieces are imported with no flavour, so add the flavour first if you want to keep it). Confirm to import. Importing the same file twice adds nothing.

**Export CSV** writes the same format, so you can round-trip or back up.

## API reference

Base URL: `https://<project-ref>.supabase.co/functions/v1/gum`. Every request needs `Authorization: Bearer <GUM_API_TOKEN>`. Responses are JSON with `Cache-Control: no-store`.

| Endpoint | Body | Success |
|---|---|---|
| `POST /log` | all optional: `{ "flavor": "Wintermint", "note": "after lunch", "chewed_at": "2026-12-09T13:05:00-05:00", "count": 2 }` | `201` with the summary + `logged` (the new rows) + `message` |
| `GET /summary` | – | `200` with the summary + `message` |
| `GET /widget` | – | `200` with the summary + `days`, `hours`, `hours_days`, `recent` + `message` (everything the Scriptable widget shows, in one call) |
| `POST /undo` | – | `200` with the summary + `undone` + `message`; `404 nothing_to_undo` if nothing was logged in the last 10 minutes |

The summary:

```json
{
  "date": "2026-12-10",
  "today_count": 3,
  "daily_limit": 8,
  "remaining": 5,
  "over_limit": false,
  "last_chewed_at": "2026-12-10T14:52:10.000Z",
  "avg_7d": 6.86,
  "avg_prev_7d": 6.71,
  "quick_repeat_minutes": 30,
  "short_gaps_today": 1,
  "shortest_gap_today_ms": 720000,
  "short_gaps_14d": [{ "date": "2026-11-27", "count": 0 }, "… 14 days, oldest first, ending today"],
  "quick_repeat_until": "2026-12-10T15:22:10.000Z",
  "flavors": ["Peppermint", "Wintermint"],
  "last_flavor": "Wintermint",
  "today_by_flavor": [{ "flavor": "Peppermint", "count": 2 }, { "flavor": "Wintermint", "count": 1 }],
  "flavors_14d": [
    { "date": "2026-11-27", "count": 7, "by_flavor": [{ "flavor": "Peppermint", "count": 4 }, { "flavor": "Wintermint", "count": 3 }] },
    "… 14 days, oldest first, ending today"
  ],
  "flavor_stats": [
    { "flavor": "Peppermint", "avg_7d": 3.43, "next_gap_today_ms": 5400000, "next_gaps_today": 1, "next_gap_14d_ms": 6720000, "next_gaps_14d": 31 },
    { "flavor": "Wintermint", "avg_7d": 2.14, "next_gap_today_ms": 3000000, "next_gaps_today": 1, "next_gap_14d_ms": 7380000, "next_gaps_14d": 19 }
  ],
  "message": "3 today (5 left). Last piece 42 min ago."
}
```

`GET /widget` adds:

```json
{
  "days": [{ "date": "2026-11-27", "count": 7 }, "… 14 days, oldest first, ending today"],
  "hours": [0, 0, 0, 0, 0, 0, 1, 3, 6, 9, 14, 11, 8, 12, 15, 13, 10, 9, 7, 8, 6, 4, 2, 1],
  "hours_days": 30,
  "recent": [{ "chewed_at": "2026-12-10T19:28:00.000Z", "time": "2:28 PM", "day": "Today", "note": "after lunch", "flavor": "Peppermint" }]
}
```

- `days` has one entry per Toronto calendar day, zero-filled. `hours` counts pieces by Toronto hour of day (0 = midnight) over the last `hours_days` days. `recent` is your 5 most recent pieces, newest first, with the time and day already formatted for Toronto.
- `today_count` counts the current Toronto calendar day.
- Short gaps ([rules](#short-gaps)): `quick_repeat_minutes` is N; `short_gaps_today` counts short gaps whose later piece is today; `shortest_gap_today_ms` is the shortest gap between tapped pieces ending today (`null` without one); `short_gaps_14d` is the count per day for the same 14 days as `days`; `quick_repeat_until` is when the N-minute mark after your last piece is reached, while it is still ahead (`null` once passed, with no pieces, or when the last piece was backfilled).
- Flavours ([rules](#flavours)): `flavors` is your list, in order. `last_flavor` is the current flavour: the one picked last, or the first in the list if none was. `today_by_flavor` and each day's `by_flavor` in `flavors_14d` count pieces per flavour: every listed flavour, in order, even at 0, then any others, then `null` (no flavour) when there are such pieces. `recent` pieces carry their `flavor` (`null` for none).
- `flavor_stats` has one entry per flavour, in the same order (listed flavours always; others and `null` only when they have figures). `avg_7d` is that flavour's pieces per day over the same days as `avg_7d` (`null` when that is). `next_gap_today_ms` and `next_gap_14d_ms` are the average time from a piece of that flavour to the next piece, today and over the last 14 days including today, and `next_gaps_today` and `next_gaps_14d` how many gaps each is over; `null` with none. Only gaps between two tapped pieces on the same Toronto day count.
- `flavor` on `POST /log` is matched to your list in any case and saved with the list's spelling. Without it, the pieces get `last_flavor`. A tap (one piece, now) that names a flavour also makes it `last_flavor`.
- A plain `POST /log` is a tap. With a `chewed_at` more than 2 minutes from now, or a `count` above 1, the pieces are saved as backfill and don't take part in short gaps.
- `avg_7d` is the mean pieces per day over the 7 full days before today; `avg_prev_7d` is the 7 days before that. Days before your first-ever piece are left out, and days with no pieces after that count as zero. Both are `null` with no history.
- `count` pieces are logged one minute apart, ending at `chewed_at` (default: now).
- `chewed_at` more than one minute in the future is rejected. A time without a UTC offset is read as Toronto time.

Errors use the shape `{ "error": "<code>", "message": "<human text>" }`:

| Status | Code | When |
|---|---|---|
| 400 | `invalid_json`, `invalid_body`, `invalid_note`, `invalid_count`, `invalid_chewed_at`, `future_chewed_at`, `invalid_flavor` | bad input (the message says which field and why). For a flavour that isn't in your list, the body also has `"field": "flavor"` and `"flavors"` (the choices), e.g. `Unknown flavour "Spearmint". Use one of: Peppermint, Wintermint.` |
| 401 | `unauthorized` | missing or wrong token |
| 403 | `origin_not_allowed` | browser request from an origin other than the dashboard |
| 404 | `not_found`, `nothing_to_undo` | unknown path, or nothing to undo |
| 405 | `method_not_allowed` | e.g. `GET /log` (see the `Allow` header) |
| 413 | `body_too_large` | body over 4 KB |
| 429 | `rate_limited` | over 30 requests per minute (see `Retry-After`) |
| 500 | `server_misconfigured`, `internal` | a secret is missing or invalid, or the database failed |

Example:

```bash
curl -s -X POST "$FUNCTION_URL/log" -H "Authorization: Bearer $GUM_API_TOKEN" \
  -H 'Content-Type: application/json' -d '{"flavor":"wintermint","note":"after lunch"}'
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| Shortcut notification says `Invalid token.` or `Missing token…` | Check the `Authorization` header: `Bearer`, one space, then the token, with no quotes. After a rotation, update every Gum shortcut. |
| Shortcut notification says `Unknown flavour "…"` | The shortcut's `flavor` field doesn't match a flavour in your list (case doesn't matter, spelling does). Fix the field, or [add the flavour](#flavours). Nothing was logged. |
| Shortcut runs but no notification appears | **Settings > Notifications > Shortcuts**: allow notifications. |
| `Too many requests. Try again in Ns.` | More than 30 calls in a minute. Wait a few seconds. |
| Widget shows **Stale** | It couldn't reach the API (no network, or the Supabase project is paused) and is showing the last good data. It retries every ~15 minutes. **Check token** means the token was rejected: run the script and update it. |
| Widget says **Tap to set up** | The Keychain values are missing. Run the Gum script in Scriptable. |
| No sign-in email | Check spam. The built-in sender only delivers to your Supabase organization's members and is rate-limited; wait a bit, or set up custom SMTP. |
| "Supabase only sends 2 sign-in emails an hour" | The built-in sender's limit (2 emails an hour for the whole project) is used up. If an earlier email arrived, tap **I already have a link or code** and paste its newest link. Otherwise wait an hour, or set up custom SMTP to raise the limit. |
| "That link was already used or has expired" | The link was opened (that signs in Safari and uses it up), is over an hour old, or a newer email replaced it. Tap **Send again** and paste the newest link without opening it. |
| "That isn't the sign-in link" | A different link was copied. In the email, touch and hold **Sign in**, then **Copy Link**. |
| "That email has no account here" when signing in | Sign-ups are disabled and that email has no account. Use your own email, or re-enable sign-ups temporarily. |
| Dashboard shows **Offline · N waiting** | Those pieces are saved on the phone and sync automatically when you're back online. |
| Home Screen still shows the old icon | iOS keeps the icon from when you added the app. Delete **Gum** from the Home Screen, then in Safari add the dashboard again. |
| Everything fails after a week away | Supabase paused the Free project. Restore it in the Supabase dashboard. |
| `server_misconfigured` | A function secret is missing or malformed. Re-run `scripts/rotate-token.sh --owner … --origin …`. |

## Security notes

- **Small, revocable token.** The phone holds only your API token. It can log, undo the last 10 minutes, read the summary, and read the widget's view (daily counts and short-gap counts for 14 days, a 30-day time-of-day count and your 5 most recent pieces with their notes), all for your user only. It cannot read the rest of your history, change your settings (beyond the current flavour, which a log with a flavour sets) or touch any other account. Rotating it cuts off the old one immediately.
- **Server-side check.** The Edge Function compares the token in constant time (SHA-256 of both sides, then an XOR loop), uses the service role internally, and scopes every query to `GUM_OWNER_USER_ID`.
- **Row Level Security.** It is on for every table, with policies limited to `auth.uid() = user_id` for signed-in users. The public (anon) role has no grants at all, and the internal rate-limit table is reachable only by the service role. `scripts/rls-check.sh` proves the anon key can read nothing.
- **Database checks** back up the API's: notes of at most 140 characters, a daily limit of 1–40, a short-gap time of 5–240 minutes, a `source` of `tap`, `backfill` or `import`, a flavour of 1–40 characters, a list of 1–12 flavours with the current one in it, and no times more than 5 minutes in the future.
- **Web security.** CORS allows only the dashboard origin. The dashboard is served with a strict Content-Security-Policy (no inline scripts, connections only to Supabase), `frame-ancestors 'none'`, `nosniff` and a strict referrer policy (`apps/web/vercel.json`).
- **Pasted sign-in links are never opened.** The app only reads the token out of the link and verifies it with Supabase (`verifyOtp` with `token_hash`). A link for another Supabase project is refused.
- **No secrets in git.** `.env*` (except the examples), `supabase/functions/.env` and `.vercel/` are ignored. The token is printed once and never stored in the repo.

## Phone setup in 10 minutes

You need: the dashboard URL, the API URL (both under **Phone setup & account** once signed in), and your API token.

- [ ] **Install the PWA.** In Safari, open the dashboard URL, then **Share > Add to Home Screen > Add**.
- [ ] **Sign in.** Open **Gum** from the Home Screen, enter your email and tap **Email me a link**. In Mail, touch and hold the link, tap **Copy Link** (don't open it), then in Gum tap **Paste link**.
- [ ] **Get the token onto the phone** from your password manager, or with `rotate-token.sh --copy` and Universal Clipboard.
- [ ] **Install Scriptable and paste the script.** Install Scriptable from the App Store. In Gum, go to **Phone setup & account > Copy widget script**. In Scriptable, tap **+**, paste, name it **Gum**, and tap ▶. Paste the API URL, token and dashboard URL, and wait for **Connected**.
- [ ] **Build the Shortcuts** ([details](#4-shortcuts)):
  - **Peppermint:** Get Contents of URL, `POST …/gum/log`, header `Authorization: Bearer <token>`, JSON body with a Text field `flavor` = `Peppermint`. Then Get Dictionary Value `message`, then Show Notification. Run it once and choose **Always Allow**.
  - **Wintermint:** duplicate Peppermint and change the field to `Wintermint`.
  - Optional: **Log gum with note** (Ask for Input, then a JSON field `note` = Provided Input) and **Undo gum** (the same request to `…/gum/undo`).
  - An old **Log gum** shortcut keeps working and logs the flavour you picked last.
- [ ] **Make a Shortcuts folder called Gum** with Peppermint and Wintermint in it (**New Folder**, then touch and hold each > **Move** > **Gum**).
- [ ] **Add the widgets.** Home Screen **Edit > Add Widget**:
  - **Shortcuts**, **medium** size, with Folder set to **Gum**: one widget with both buttons.
  - **Scriptable** (small, medium or large) with Script set to **Gum**.
- [ ] **Optional extras:** Back Tap (**Settings > Accessibility > Touch > Back Tap > Double Tap > Peppermint**, say) and the Action Button (**Settings > Action Button > Shortcut**).
- [ ] **Import your old CSV.** In Gum, go to **Your data > Import CSV**, pick the file, check the preview, and tap **Import**.
