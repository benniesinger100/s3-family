#!/usr/bin/env node
// End-to-end test of short gaps ("quick repeats") on the dashboard: a production build in
// Chromium at 390px, signed in, with Supabase mocked at the network layer (an in-memory
// gum.pieces / gum.settings) and the page clock frozen so the countdown can be checked to the
// second. No real project is touched.
//
//   npm run e2e                      (runs this after the sign-in test)
//   E2E_SHOTS=/some/dir node apps/web/e2e/shortgaps.e2e.mjs   also saves 390px screenshots:
//     button red with the countdown, button back to normal, and a history day with flags,
//     each with the phone in light and in dark mode (the dashboard itself is always dark).
//
// Needs Playwright and its Chromium, found locally or globally (see signin.e2e.mjs).
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUPA = 'https://e2etestprojectref00.supabase.co';
const PORT = 4175;
const APP = `http://127.0.0.1:${PORT}`;
const USER_ID = '11111111-2222-4333-8444-555555555555';
const EMAIL = 'me@example.com';
const SHOTS = process.env.E2E_SHOTS || null;

// Wed Dec 10 2026, 2:11:36 PM in Toronto (EST, UTC-5): 11:36 after a 2:00 PM piece, so the
// 30-minute mark is 18:24 away, as in the request.
const NOW = Date.parse('2026-12-10T19:11:36Z');
const toronto = (day, hm) => {
  const [h, m] = hm.split(':').map(Number);
  return new Date(Date.parse(`${day}T00:00:00Z`) + ((h + 5) * 60 + m) * 60_000).toISOString();
};

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  try {
    return req('playwright');
  } catch {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return req(path.join(globalRoot, 'playwright'));
  }
}

/** The data: today has 6 pieces and 2 short gaps (one of them across midnight). */
function seed() {
  const rows = [];
  let n = 0;
  const add = (day, hm, source = 'tap', note = null) =>
    rows.push({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, user_id: USER_ID, chewed_at: toronto(day, hm), note, source, created_at: toronto(day, hm) });
  // Older days, for the 14-day chart (Dec 6 has one short gap).
  for (const [day, times] of [
    ['2026-12-04', ['09:00', '13:00', '17:00', '21:00']],
    ['2026-12-05', ['10:00', '15:00', '20:00']],
    ['2026-12-06', ['09:00', '09:25', '14:00', '19:00', '22:00']],
    ['2026-12-07', ['11:00', '16:00']],
    ['2026-12-08', ['08:00', '12:00', '16:00', '20:00', '22:30']],
  ]) for (const t of times) add(day, t);
  // Yesterday: 9:00 → 9:20 is short; the 6:00 PM piece is followed by a backfilled batch
  // a minute apart, which must not count.
  add('2026-12-09', '09:00', 'tap', 'coffee');
  add('2026-12-09', '09:20');
  add('2026-12-09', '13:00');
  add('2026-12-09', '18:00', 'tap', 'after dinner');
  add('2026-12-09', '18:01', 'backfill');
  add('2026-12-09', '18:02', 'backfill');
  add('2026-12-09', '23:50');
  // Today.
  add('2026-12-10', '00:05', 'tap', 'late show'); // 15 min after 11:50 PM: short, counts today
  add('2026-12-10', '08:30', 'tap', 'commute');
  add('2026-12-10', '10:00', 'tap', 'meeting');
  add('2026-12-10', '10:12'); // 12 min after 10:00: short
  add('2026-12-10', '12:00', 'tap', 'after lunch');
  add('2026-12-10', '14:00');
  return rows;
}

// --- Fake Supabase -------------------------------------------------------------------------
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function session() {
  const exp = Math.floor(NOW / 1000) + 24 * 3600;
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL, app_metadata: {}, user_metadata: {}, created_at: new Date(NOW).toISOString() };
  const jwt = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp })}.e2e`;
  return { access_token: jwt, token_type: 'bearer', expires_in: 24 * 3600, expires_at: exp, refresh_token: 'e2e-refresh', user };
}

/** A tiny PostgREST: enough of gum.pieces and gum.settings for the dashboard. */
function fakeDb() {
  const db = { pieces: seed(), settings: [{ user_id: USER_ID, daily_limit: 8, quick_repeat_minutes: 30 }], writes: [] };
  const filter = (rows, q) =>
    rows.filter((r) => {
      for (const [k, v] of q) {
        if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue;
        const [op, ...rest] = v.split('.');
        const val = rest.join('.');
        if (op === 'eq' && String(r[k]) !== val) return false;
        if (op === 'gte' && !(Date.parse(r[k]) >= Date.parse(val))) return false;
        if (op === 'in' && !val.replace(/[()"]/g, '').split(',').includes(String(r[k]))) return false;
      }
      return true;
    });
  return { db, filter };
}

async function openPage(browser, { colorScheme = 'dark' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block', colorScheme });
  const { db, filter } = fakeDb();
  const json = (route, status, body, headers = {}) =>
    status === 204 ? route.fulfill({ status, headers }) : route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers });
  await ctx.routeWebSocket(/\/realtime\/v1\//, () => {});
  await ctx.route(`${SUPA}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const q = [...url.searchParams];
    const table = url.pathname.replace('/rest/v1/', '');
    if (url.pathname.startsWith('/auth/v1/')) return json(route, 200, url.pathname.endsWith('/user') ? session().user : session());
    if (!url.pathname.startsWith('/rest/v1/')) return json(route, 404, { message: `not mocked: ${url.pathname}` });
    assert.equal(req.headers()[req.method() === 'GET' || req.method() === 'HEAD' ? 'accept-profile' : 'content-profile'], 'gum', 'schema gum');
    const rows = db[table];
    if (!rows) return json(route, 404, { message: `no table ${table}` });
    if (req.method() === 'GET') {
      let out = filter(rows, q);
      const order = url.searchParams.get('order') ?? '';
      if (order.startsWith('chewed_at')) {
        const desc = order.startsWith('chewed_at.desc');
        out = [...out].sort((a, b) => (desc ? -1 : 1) * (Date.parse(a.chewed_at) - Date.parse(b.chewed_at)));
      }
      const limit = Number(url.searchParams.get('limit') ?? Infinity);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return json(route, 200, out.slice(offset, offset + limit));
    }
    const body = req.postDataJSON();
    db.writes.push({ method: req.method(), table, body });
    if (req.method() === 'POST') {
      for (const r of [].concat(body)) {
        if (table === 'settings') {
          const s = rows.find((x) => x.user_id === r.user_id);
          if (s) Object.assign(s, r);
          else rows.push(r);
        } else if (!rows.some((x) => x.id === r.id)) rows.push({ id: r.id ?? `new-${rows.length}`, source: 'tap', created_at: new Date().toISOString(), ...r });
      }
      return json(route, 201, []);
    }
    if (req.method() === 'PATCH') {
      for (const r of filter(rows, q)) Object.assign(r, body);
      return json(route, 204, null);
    }
    if (req.method() === 'DELETE') {
      const gone = new Set(filter(rows, q).map((r) => r.id));
      db[table] = rows.filter((r) => !gone.has(r.id));
      return json(route, 204, null);
    }
    return json(route, 405, {});
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await page.clock.install({ time: NOW - 3000 });
  const key = `sb-${new URL(SUPA).hostname.split('.')[0]}-auth-token`;
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [key, JSON.stringify(session())]);
  await page.goto(APP);
  await page.getByRole('button', { name: /new piece/i }).waitFor({ timeout: 10_000 });
  await page.locator('.day-group').first().waitFor();
  // Let the first load and outbox flush finish, then land on NOW exactly.
  await sleep(300);
  await page.clock.runFor(3000);
  await sleep(100);
  return { ctx, page, db, errors };
}

// --- Helpers -------------------------------------------------------------------------------
const button = (page) => page.locator('.new-piece');
const text = async (loc) => ((await loc.innerText()) ?? '').replace(/\s+/g, ' ').trim();
const figure = (page, label) => page.locator('.figure', { has: page.locator('dt', { hasText: label }) }).locator('.figure-value');
const dayGroup = (page, label) => page.locator('.day-group', { has: page.locator('.day-head', { hasText: label }) });
const row = (group, time) => group.locator('.piece-row', { has: group.page().locator('.piece-time', { hasText: new RegExp(`^${time}$`) }) });
const settle = async (page, ms = 1000) => page.clock.runFor(ms);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Wait until `fn` passes. The app's timers run on the frozen page clock but IndexedDB and
 * fetch run in real time, so alternate small clock steps with short real waits.
 */
async function until(page, fn, { step = 100, tries = 80 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
    }
    await page.clock.runFor(step);
    await sleep(40);
  }
  throw last;
}
const sinceText = async (page) =>
  `${((await page.locator('.since-value').textContent()) ?? '').trim()} ${((await page.locator('.since-label').textContent()) ?? '').trim()}`;

const tests = [
  ['the button is red with a live "30-min mark in mm:ss" countdown, ticking every second', async ({ page }) => {
    assert.match(await button(page).getAttribute('class'), /is-quick/);
    assert.equal(await text(page.locator('.quick-countdown')), '30-min mark in 18:24');
    await settle(page, 1000);
    assert.equal(await text(page.locator('.quick-countdown-time')), '18:23');
    await settle(page, 60_000);
    assert.equal(await text(page.locator('.quick-countdown-time')), '17:23');
    // The words carry the meaning: the button's accessible description is the countdown.
    assert.equal(await button(page).getAttribute('aria-describedby'), 'quick-note');
    // White text on the red disc.
    const [bg, fg] = await button(page).evaluate((el) => [getComputedStyle(el).backgroundImage, getComputedStyle(el).color]);
    assert.match(bg, /rgb\(198, 40, 40\)/);
    assert.equal(fg, 'rgb(255, 255, 255)');
  }],
  ['at the 30-minute mark it goes back to normal and the usual "since your last piece" timer', async ({ page }) => {
    await settle(page, (18 * 60 + 23) * 1000);
    assert.match(await button(page).getAttribute('class'), /is-quick/);
    assert.equal(await text(page.locator('.quick-countdown-time')), '00:01');
    await settle(page, 1000);
    assert.doesNotMatch(await button(page).getAttribute('class'), /is-quick/);
    assert.equal(await page.locator('.quick-countdown').count(), 0);
    assert.equal(await sinceText(page), '0:30:00 since your last piece');
  }],
  ['the red button still logs (as a tap), and the countdown restarts from the new piece', async ({ page, db }) => {
    await button(page).click();
    const insert = await until(page, () => {
      const w = db.writes.find((x) => x.method === 'POST' && x.table === 'pieces');
      assert.ok(w, 'a piece was sent');
      return w;
    });
    assert.equal([].concat(insert.body)[0].source, 'tap');
    await until(page, async () => assert.match(await text(page.locator('.today-count')), /^7/));
    assert.match(await text(page.locator('.quick-countdown')), /^30-min mark in (30:00|29:5\d)$/);
    // 2:00 PM is now followed by a piece 11 min later: a third short gap today.
    assert.equal(await text(figure(page, 'Short gaps today')), '3');
    // The tap carries the switch's flavour (Peppermint, the first, as these settings have none).
    assert.equal(await text(dayGroup(page, 'Today').locator('.day-count')), '7 pieces · 1 Peppermint · 6 no flavour · 3 short gaps');
  }],
  ['figures: short gaps today, shortest gap today (taps only) next to longest gap today', async ({ page }) => {
    assert.equal(await text(figure(page, 'Short gaps today')), '2');
    assert.equal(await text(figure(page, 'Shortest gap today')), '12m');
    assert.equal(await text(figure(page, 'Longest gap today')), '8h 25m');
    const labels = await page.locator('.figure dt').allTextContents();
    assert.equal(labels.indexOf('Shortest gap today') + 1, labels.indexOf('Longest gap today'), 'shortest sits next to longest');
  }],
  ['history: day headers count short gaps, and flagged pieces show a red marker and "next +12m"', async ({ page }) => {
    const today = dayGroup(page, 'Today');
    assert.equal(await text(today.locator('.day-count')), '6 pieces · 2 short gaps');
    assert.equal(await text(row(today, '10:00 AM').locator('.quick-flag')), 'next +12m');
    assert.equal(await row(today, '10:00 AM').locator('.quick-dot').count(), 1);
    assert.match(await row(today, '10:00 AM').getAttribute('aria-label'), /short gap: next piece 12m later/);
    for (const t of ['12:05 AM', '8:30 AM', '10:12 AM', '12:00 PM', '2:00 PM']) assert.equal(await row(today, t).locator('.quick-flag').count(), 0, t);
    const yesterday = dayGroup(page, 'Yesterday');
    // Across midnight: 11:50 PM is flagged, and the gap counts for today, not yesterday.
    assert.equal(await text(row(yesterday, '11:50 PM').locator('.quick-flag')), 'next +15m');
    assert.equal(await text(row(yesterday, '9:00 AM').locator('.quick-flag')), 'next +20m');
    assert.equal(await text(yesterday.locator('.day-count')), '7 pieces · 1 short gap');
    // The backfilled batch a minute apart is not flagged, nor the tap before it.
    for (const t of ['6:00 PM', '6:01 PM', '6:02 PM']) assert.equal(await row(yesterday, t).locator('.quick-flag').count(), 0, t);
  }],
  ['14-day chart: a small red number under each day with short gaps, also in the table', async ({ page }) => {
    const labels = await page.locator('.short-gap-label').allTextContents();
    assert.deepEqual(labels, ['1', '1', '2']); // Dec 6, Dec 9, today
    assert.match(await page.locator('svg.chart').getAttribute('aria-label'), /4 short gaps\.$/);
    assert.match(await text(page.locator('.chart-caption')), /Red numbers under the days count short gaps: a piece started under 30 min after the one before/);
    await page.getByText('Show as table').click();
    const first = await page.locator('.table-view tbody tr').first().locator('td').allTextContents();
    assert.deepEqual(first, ['Today', '6', '6 no flavour', '2']);
  }],
  ['the edit modal shows the flag; editing the time recalculates everything', async ({ page, db }) => {
    const today = dayGroup(page, 'Today');
    await row(today, '10:00 AM').click();
    const dialog = page.getByRole('dialog', { name: 'Edit piece' });
    assert.match(await text(dialog.locator('.quick-note')), /Short gap: the next piece \(10:12 AM\) started 12m after this one, under your 30-min mark/);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await until(page, async () => assert.equal(await dialog.count(), 0));
    await row(today, '10:12 AM').click();
    assert.equal(await dialog.locator('.quick-note').count(), 0, '10:12 is not followed by a short gap');
    await dialog.getByLabel('When (Toronto time)').fill('2026-12-10T10:45');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await until(page, () => assert.ok(db.writes.some((w) => w.method === 'PATCH' && w.body.chewed_at === toronto('2026-12-10', '10:45'))));
    await until(page, async () => assert.equal(await text(today.locator('.day-count')), '6 pieces · 1 short gap'));
    assert.equal(await row(today, '10:00 AM').locator('.quick-flag').count(), 0);
    assert.equal(await text(figure(page, 'Short gaps today')), '1');
    assert.equal(await text(figure(page, 'Shortest gap today')), '15m');
  }],
  ['deleting a piece recalculates (the gap across midnight goes away)', async ({ page }) => {
    await row(dayGroup(page, 'Today'), '12:05 AM').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await until(page, async () => assert.equal(await text(dayGroup(page, 'Today').locator('.day-count')), '5 pieces · 1 short gap'));
    assert.equal(await row(dayGroup(page, 'Yesterday'), '11:50 PM').locator('.quick-flag').count(), 0);
  }],
  ['an imported or backfilled piece says it is not counted', async ({ page }) => {
    await row(dayGroup(page, 'Yesterday'), '6:01 PM').click();
    assert.match(await text(page.locator('.source-note')), /Added with Add past pieces, so it isn't counted for short gaps/);
  }],
  ['N is editable next to the daily limit, saved to gum.settings, and changes the button', async ({ page, db }) => {
    await page.getByRole('button', { name: 'Lengthen the short-gap time by 5 minutes' }).click();
    assert.match(await text(page.locator('.stepper-value-wide')), /^35 min$/);
    await until(page, () => assert.deepEqual(db.writes.find((x) => x.table === 'settings')?.body, { user_id: USER_ID, quick_repeat_minutes: 35 }));
    assert.match(await text(page.locator('.quick-countdown')), /^35-min mark in 2[23]:\d\d$/);
    assert.equal(await text(figure(page, 'Short gaps today')), '2');
    assert.match(await text(page.locator('.figure-sub', { hasText: 'apart' })), /under 35 min apart/);
  }],
  ['"Add past pieces" saves as backfill and adds no short gaps', async ({ page, db }) => {
    const past = page.locator('section[aria-labelledby="past-h"]');
    await past.getByLabel('When (Toronto time)').fill('2026-12-10T13:00');
    await past.getByRole('button', { name: 'One more' }).click();
    await past.getByRole('button', { name: 'Add 2 pieces' }).click();
    const insert = await until(page, () => {
      const w = db.writes.find((x) => x.method === 'POST' && x.table === 'pieces');
      assert.ok(w, 'pieces were sent');
      return w;
    });
    assert.deepEqual([].concat(insert.body).map((r) => r.source), ['backfill', 'backfill']);
    await until(page, async () =>
      assert.equal(await text(dayGroup(page, 'Today').locator('.day-count')), '8 pieces · 2 Peppermint · 6 no flavour · 2 short gaps'),
    );
  }],
  ['with no pieces the button is normal', async ({ page, db }) => {
    db.pieces.length = 0;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await until(page, async () => assert.equal(await sinceText(page), 'No pieces yet Tap the button when you start one'));
    assert.doesNotMatch(await button(page).getAttribute('class'), /is-quick/);
    assert.equal(await text(figure(page, 'Shortest gap today')), '–');
  }],
];

// --- Run -----------------------------------------------------------------------------------
process.env.VITE_SUPABASE_URL = SUPA;
process.env.VITE_SUPABASE_ANON_KEY = 'sb_publishable_e2e_test_key';
const { build, preview } = await import('vite');
const configFile = path.join(web, 'vite.config.ts');
console.log('Building the dashboard against a mocked Supabase…');
await build({ root: web, configFile, logLevel: 'warn', build: { outDir: 'dist-e2e', emptyOutDir: true } });
const server = await preview({ root: web, configFile, logLevel: 'warn', build: { outDir: 'dist-e2e' }, preview: { host: '127.0.0.1', port: PORT, strictPort: true } });

const { chromium } = loadPlaywright();
const browser = await chromium.launch();
let failed = 0;
try {
  for (const [name, fn] of tests) {
    const t = await openPage(browser);
    try {
      await fn(t);
      assert.deepEqual(t.errors, [], t.errors.join('; '));
      console.log(`  PASS  ${name}`);
    } catch (e) {
      failed++;
      console.log(`  FAIL  ${name}\n        ${String(e?.message ?? e).split('\n').join('\n        ')}`);
    } finally {
      await t.ctx.close();
    }
  }
  if (SHOTS) {
    for (const scheme of ['light', 'dark']) {
      const t = await openPage(browser, { colorScheme: scheme });
      const { page } = t;
      await page.evaluate(() => document.fonts.ready);
      await sleep(400); // let colour transitions finish (they run in real time)
      await page.screenshot({ path: path.join(SHOTS, `button-red-${scheme}.png`) });
      await settle(page, (18 * 60 + 24) * 1000);
      await sleep(400);
      await page.screenshot({ path: path.join(SHOTS, `button-normal-${scheme}.png`) });
      // Viewport shots scrolled to a section (an element shot would stitch the sticky top bar in).
      const shoot = async (selector, name) => {
        await page.locator(selector).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 76));
        await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
      };
      await shoot('section[aria-labelledby="fig-h"]', 'figures-chart');
      await shoot('section[aria-labelledby="hist-h"]', 'history-flags');
      await t.ctx.close();
    }
    console.log(`  saved screenshots to ${SHOTS}`);
  }
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
