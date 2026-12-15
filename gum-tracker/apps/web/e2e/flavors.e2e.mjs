#!/usr/bin/env node
// End-to-end test of flavours on the dashboard: a production build in Chromium at 390px,
// signed in, with Supabase mocked at the network layer (an in-memory gum.pieces and
// gum.settings with flavors and last_flavor) and the page clock frozen. No real project is
// touched.
//
//   npm run e2e                      (runs this after the short-gap test)
//   E2E_SHOTS=/some/dir node apps/web/e2e/flavors.e2e.mjs   also saves 390px screenshots of
//     the switch above New piece, the history with badges and the stacked 14-day chart.
//
// Needs Playwright and its Chromium, found locally or globally (see signin.e2e.mjs).
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUPA = 'https://e2etestprojectref00.supabase.co';
const PORT = 4176;
const APP = `http://127.0.0.1:${PORT}`;
const USER_ID = '11111111-2222-4333-8444-555555555555';
const EMAIL = 'me@example.com';
const SHOTS = process.env.E2E_SHOTS || null;

// Tue Dec 15 2026, 3:00 PM in Toronto (EST, UTC-5): an hour after the last piece, so the
// New piece button is in its normal state.
const NOW = Date.parse('2026-12-15T20:00:00Z');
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

const P = 'Peppermint';
const W = 'Wintermint';

/**
 * 14 days: Dec 2–7 from before flavours (no flavour), then Peppermint and Wintermint; Dec 13
 * mixes in a piece with no flavour. Today has 6 pieces: 4 Peppermint, 2 Wintermint and two
 * short gaps (8:00 → 8:20 and 12:00 → 12:10).
 */
function seed() {
  const rows = [];
  let n = 0;
  const add = (day, hm, flavor, source = 'tap', note = null) =>
    rows.push({
      id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      user_id: USER_ID,
      chewed_at: toronto(day, hm),
      note,
      source,
      flavor,
      created_at: toronto(day, hm),
    });
  const hours = (k) => Array.from({ length: k }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`);
  for (const [day, k] of [
    ['2026-12-02', 5],
    ['2026-12-03', 6],
    ['2026-12-04', 4],
    ['2026-12-05', 7],
    ['2026-12-06', 5],
    ['2026-12-07', 9],
  ])
    for (const t of hours(k)) add(day, t, null);
  for (const [day, flavors] of [
    ['2026-12-08', [P, W, P, W, P]],
    ['2026-12-09', [P, P, W, P, W, P, W]],
    ['2026-12-10', [W, W, W, W, W]],
    ['2026-12-11', [P, P, W, P, P, W, P, W, P]],
    ['2026-12-12', [P, W, P, W]],
    ['2026-12-13', [P, P, W, null, P]],
    ['2026-12-14', [P, W, P, P, W, P]],
  ])
    flavors.forEach((f, i) => add(day, hours(flavors.length)[i], f));
  add('2026-12-15', '08:00', P, 'tap', 'coffee');
  add('2026-12-15', '08:20', P); // short gap
  add('2026-12-15', '10:00', W, 'tap', 'meeting');
  add('2026-12-15', '12:00', P, 'tap', 'after lunch');
  add('2026-12-15', '12:10', W); // short gap
  add('2026-12-15', '14:00', P);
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

/** A tiny PostgREST over gum.pieces and gum.settings (shared by "devices" when passed in). */
function fakeDb() {
  return {
    pieces: seed(),
    settings: [{ user_id: USER_ID, daily_limit: 8, quick_repeat_minutes: 30, flavors: [P, W], last_flavor: W }],
    writes: [],
  };
}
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
/** PostgREST returns only the selected columns. */
const pick = (rows, select) => {
  if (!select || select === '*') return rows;
  const cols = select.split(',').map((c) => c.trim());
  return rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null])));
};

async function openPage(browser, { db = fakeDb(), colorScheme = 'dark' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block', colorScheme, acceptDownloads: true });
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
      return json(route, 200, pick(out.slice(offset, offset + limit), url.searchParams.get('select')));
    }
    const body = req.postDataJSON();
    db.writes.push({ method: req.method(), table, body });
    if (req.method() === 'POST') {
      for (const r of [].concat(body)) {
        if (table === 'settings') {
          if (r.last_flavor !== undefined && r.last_flavor !== null) {
            const s = rows.find((x) => x.user_id === r.user_id);
            // The check constraint: last_flavor must be in the list.
            if (!(s?.flavors ?? [P, W]).includes(r.last_flavor)) return json(route, 400, { code: '23514', message: 'settings_last_flavor_check' });
          }
          const s = rows.find((x) => x.user_id === r.user_id);
          if (s) Object.assign(s, r);
          else rows.push(r);
        } else if (!rows.some((x) => x.id === r.id)) rows.push({ id: r.id ?? `new-${rows.length}`, source: 'tap', flavor: null, created_at: new Date().toISOString(), ...r });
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
  await sleep(300);
  await page.clock.runFor(3000);
  await sleep(100);
  return { ctx, page, db, errors };
}

// --- Helpers -------------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = async (loc) => ((await loc.innerText()) ?? '').replace(/\s+/g, ' ').trim();
const hero = (page) => page.locator('section.hero');
const radio = (scope, name) => scope.getByRole('radio', { name, exact: true });
const dayGroup = (page, label) => page.locator('.day-group', { has: page.locator('.day-head', { hasText: label }) });
const row = (group, time) => group.locator('.piece-row', { has: group.page().locator('.piece-time', { hasText: new RegExp(`^${time}$`) }) });
const writes = (db, table, method = 'POST') => db.writes.filter((w) => w.table === table && w.method === method);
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
/** The [y, height] of each stacked segment of one day's column, bottom first. */
const segments = (page, index) =>
  page
    .locator('.bar-g')
    .nth(index)
    .locator('.bar-seg')
    .evaluateAll((els) =>
      els.map((el) => {
        const b = el.getBBox();
        return { flavor: el.getAttribute('data-flavor'), cls: el.getAttribute('class'), top: b.y, bottom: b.y + b.height, fill: getComputedStyle(el).fill };
      }),
    );

const tests = [
  ['the switch sits right above New piece and starts on the last flavour (Wintermint)', async ({ page }) => {
    const group = hero(page).getByRole('group', { name: 'Flavour for new pieces' });
    assert.deepEqual(await group.getByRole('radio').evaluateAll((els) => els.map((e) => e.value)), [P, W]);
    assert.equal(await radio(group, W).isChecked(), true);
    assert.equal(await radio(group, P).isChecked(), false);
    // Directly above the button: next in the DOM, just above it on screen, and centred with it.
    const [sw, btn] = await Promise.all([hero(page).locator('.flavor-picker').boundingBox(), page.locator('.new-piece').boundingBox()]);
    assert.ok(sw.y + sw.height <= btn.y, 'switch above the button');
    assert.ok(btn.y - (sw.y + sw.height) < 40, `close to it (${btn.y - (sw.y + sw.height)}px)`);
    assert.ok(Math.abs(sw.x + sw.width / 2 - (btn.x + btn.width / 2)) < 2, 'centred with it');
    assert.ok(sw.width <= 390 - 2 * 16, 'fits at 390px');
    const next = await hero(page).locator('.flavor-picker').evaluate((el) => el.nextElementSibling?.className);
    assert.match(next, /new-piece/);
    // Letters and names, not colour alone.
    assert.deepEqual(await hero(page).locator('.seg-label').allTextContents(), [P, W]);
    assert.deepEqual(await hero(page).locator('.flavor-badge').allTextContents(), ['P', 'W']);
  }],
  ['picking Peppermint saves last_flavor, and each tap saves the flavour with the piece', async ({ page, db }) => {
    await radio(hero(page), P).check();
    await until(page, () => assert.deepEqual(writes(db, 'settings').at(-1)?.body, { user_id: USER_ID, last_flavor: P }));
    // The chosen side fills with the flavour's colour: dark blue with white text for Peppermint.
    const face = (v) => radio(hero(page), v).locator('xpath=following-sibling::*[1]');
    const look = (loc) => loc.evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color]);
    await until(page, async () => assert.deepEqual(await look(face(P)), ['rgb(52, 102, 240)', 'rgb(255, 255, 255)']));
    await page.locator('.new-piece').click();
    const insert = await until(page, () => {
      const w = writes(db, 'pieces')[0];
      assert.ok(w, 'a piece was sent');
      return w;
    });
    const [sent] = [].concat(insert.body);
    assert.equal(sent.flavor, P);
    assert.equal(sent.source, 'tap');
    await until(page, async () => assert.match(await text(page.locator('.toast-msg')), /^Logged Peppermint · 7 today$/));
    await until(page, async () => assert.equal(await text(dayGroup(page, 'Today').locator('.day-count')), '7 pieces · 5 Peppermint · 2 Wintermint · 2 short gaps'));
    // Back to Wintermint: the next tap is Wintermint.
    await radio(hero(page), W).check();
    await until(page, async () => assert.deepEqual(await look(face(W)), ['rgb(159, 198, 238)', 'rgb(6, 16, 31)']));
    await page.locator('.new-piece').click();
    await until(page, () => assert.equal([].concat(writes(db, 'pieces')[1]?.body ?? [])[0]?.flavor, W));
    await until(page, () => assert.equal(db.settings[0].last_flavor, W));
  }],
  ['the flavour is remembered across devices (another browser opens on it)', async ({ browser, db }) => {
    db.settings[0].last_flavor = P;
    const other = await openPage(browser, { db });
    try {
      assert.equal(await radio(hero(other.page), P).isChecked(), true);
      assert.deepEqual(other.errors, []);
    } finally {
      await other.ctx.close();
    }
  }],
  ['offline, the queue keeps the flavour and the pick is saved on reconnect', async ({ ctx, page, db }) => {
    await ctx.setOffline(true);
    await radio(hero(page), P).check();
    await page.locator('.new-piece').click();
    const today = dayGroup(page, 'Today');
    await until(page, async () => assert.equal(await row(today, '3:00 PM').locator('.pill', { hasText: 'waiting to sync' }).count(), 1));
    assert.equal(await text(row(today, '3:00 PM').locator('.flavor-badge')), 'P');
    assert.equal(writes(db, 'pieces').length, 0);
    await ctx.setOffline(false);
    await until(page, () => assert.equal([].concat(writes(db, 'pieces')[0]?.body ?? [])[0]?.flavor, P), { tries: 200 });
    await until(page, () => assert.equal(db.settings[0].last_flavor, P), { tries: 200 });
    await until(page, async () => assert.equal(await row(today, '3:00 PM').locator('.pill').count(), 0));
  }],
  ['history: a P or W badge on each piece, a dashed ring for no flavour, and split day headers', async ({ page }) => {
    const today = dayGroup(page, 'Today');
    assert.equal(await text(today.locator('.day-count')), '6 pieces · 4 Peppermint · 2 Wintermint · 2 short gaps');
    const badges = await today.locator('.piece-row .flavor-badge').allTextContents();
    assert.deepEqual(badges, ['P', 'W', 'P', 'W', 'P', 'P']); // newest first
    assert.match(await row(today, '10:00 AM').getAttribute('aria-label'), /^10:00 AM, Wintermint, meeting\. Edit$/);
    assert.match(await row(today, '12:00 PM').getAttribute('aria-label'), /^12:00 PM, Peppermint, after lunch, short gap/);
    // Peppermint dark blue with white letters, Wintermint powder blue with navy letters.
    const colours = await today.locator('.piece-row .flavor-badge').evaluateAll((els) => els.map((e) => [e.textContent, getComputedStyle(e).backgroundColor, getComputedStyle(e).color]));
    assert.deepEqual(
      new Set(colours.map((c) => c.join(' '))),
      new Set(['P rgb(52, 102, 240) rgb(255, 255, 255)', 'W rgb(159, 198, 238) rgb(6, 16, 31)']),
    );
    // A day with one unflavoured piece; a day from before flavours reads as it used to.
    assert.equal(await text(dayGroup(page, 'Sun, Dec 13').locator('.day-count')), '5 pieces · 3 Peppermint · 1 Wintermint · 1 no flavour');
    await page.getByRole('button', { name: 'Show more days' }).click();
    const old = dayGroup(page, 'Mon, Dec 7');
    assert.equal(await text(old.locator('.day-count')), '9 pieces · over limit');
    const ring = old.locator('.flavor-badge').first();
    assert.equal(await ring.textContent(), '');
    assert.match(await ring.evaluate((e) => getComputedStyle(e).borderStyle), /dashed/);
    assert.match(await row(old, '8:00 AM').getAttribute('aria-label'), /^8:00 AM, No flavour\. Edit$/);
  }],
  ['edit modal: the flavour by name, changeable, including back to No flavour', async ({ page, db }) => {
    const today = dayGroup(page, 'Today');
    await row(today, '10:00 AM').click();
    const dialog = page.getByRole('dialog', { name: 'Edit piece' });
    const group = dialog.getByRole('group', { name: 'Flavour' });
    assert.deepEqual(await group.locator('.seg-label').allTextContents(), [P, W, 'No flavour']);
    assert.equal(await radio(group, W).isChecked(), true);
    await radio(group, P).check();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await until(page, () => assert.equal(writes(db, 'pieces', 'PATCH').at(-1)?.body.flavor, P));
    await until(page, async () => assert.equal(await text(row(today, '10:00 AM').locator('.flavor-badge')), 'P'));
    assert.equal(await text(today.locator('.day-count')), '6 pieces · 5 Peppermint · 1 Wintermint · 2 short gaps');
    await row(today, '10:00 AM').click();
    await radio(dialog.getByRole('group', { name: 'Flavour' }), 'No flavour').check();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await until(page, () => assert.equal(writes(db, 'pieces', 'PATCH').at(-1)?.body.flavor, null));
    await until(page, async () => assert.equal(await text(today.locator('.day-count')), '6 pieces · 4 Peppermint · 1 Wintermint · 1 no flavour · 2 short gaps'));
    // An old piece starts on No flavour and can be given one.
    await page.getByRole('button', { name: 'Show more days' }).click();
    await row(dayGroup(page, 'Mon, Dec 7'), '9:00 AM').click();
    assert.equal(await radio(dialog.getByRole('group', { name: 'Flavour' }), 'No flavour').isChecked(), true);
    await radio(dialog.getByRole('group', { name: 'Flavour' }), W).check();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await until(page, () => assert.equal(writes(db, 'pieces', 'PATCH').at(-1)?.body.flavor, W));
  }],
  ['"Add past pieces" has a flavour picker that starts on the switch\'s flavour', async ({ page, db }) => {
    const past = page.locator('section[aria-labelledby="past-h"]');
    const group = past.getByRole('group', { name: 'Flavour' });
    assert.equal(await radio(group, W).isChecked(), true);
    await radio(group, P).check();
    await past.getByLabel('When (Toronto time)').fill('2026-12-15T13:00');
    await past.getByRole('button', { name: 'One more' }).click();
    await past.getByRole('button', { name: 'Add 2 pieces' }).click();
    const insert = await until(page, () => {
      const w = writes(db, 'pieces')[0];
      assert.ok(w);
      return w;
    });
    assert.deepEqual([].concat(insert.body).map((r) => [r.source, r.flavor]), [['backfill', P], ['backfill', P]]);
    await until(page, async () => assert.match(await text(page.locator('.toast-msg')), /^Added 2 Peppermint pieces · Today$/));
    // The switch is unchanged by a backfill.
    assert.equal(await radio(hero(page), W).isChecked(), true);
    assert.equal(writes(db, 'settings').length, 0);
  }],
  ['figures: today split by flavour', async ({ page }) => {
    const tile = page.locator('.figure', { has: page.locator('dt', { hasText: 'Today by flavour' }) });
    assert.equal(await text(tile.locator('.split-items')), 'P 4 Peppermint W 2 Wintermint');
    const grow = await tile.locator('.split-seg').evaluateAll((els) => els.map((e) => e.style.flexGrow));
    assert.deepEqual(grow, ['4', '2']);
    assert.equal(await tile.locator('.split-bar').getAttribute('aria-label'), 'Today: 4 Peppermint, 2 Wintermint');
  }],
  ['figures: time until the next piece and pieces per day, by flavour', async ({ page }) => {
    const tile = page.locator('.figure', { has: page.locator('dt', { hasText: /^By flavour$/ }) });
    const table = tile.getByRole('table', { name: 'By flavour' });
    const cells = await table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.innerText.replace(/\s+/g, ' ').trim())));
    // Today: P 8:00 -> 20m, 8:20 -> 1h40, 12:00 -> 10m (43m); W 10:00 -> 2h, 12:10 -> 1h50 (1h 55m).
    // 14 days add hourly pieces: P 18 more 1h gaps (57m), W 15 (1h 06m), no flavour 31 (1h 00m).
    // Per day, Dec 8-14: 22 P, 18 W and 1 no flavour over 7 days.
    assert.deepEqual(cells, [
      ['P Peppermint', '43m', '57m', '3.1'],
      ['W Wintermint', '1h 55m', '1h 06m', '2.6'],
      ['No flavour', '–', '1h 00m', '0.1'],
    ]);
    // Headers name each column for screen readers: the group, Today / 14 days, Per day.
    const heads = await table.locator('thead th').allInnerTexts();
    assert.deepEqual(heads.map((h) => h.trim()), ['Flavour', 'Time until next piece', 'Per day', 'Today', '14 days']);
    assert.match(await text(tile.locator('.flavor-stats-note')), /overnight gap doesn’t count/);
    // Fits the phone: no sideways scroll inside the tile, and names are never split mid-word.
    const [tw, cw] = await tile.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    assert.ok(tw <= cw, `fits (${tw} > ${cw})`);
    const lines = await table.locator('.flavor-stats-name').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight || '20'))));
    assert.ok(lines.every((n) => n === 1), `one line each (${lines})`);
  }],
  ['14-day chart: stacked by flavour with a legend, the limit line and short-gap numbers', async ({ page }) => {
    assert.equal(await page.locator('.bar-g').count(), 14);
    // Today (last column): Peppermint at the bottom, Wintermint on top, 4:2, with a 2px gap.
    const today = await segments(page, 13);
    assert.deepEqual(today.map((s) => s.flavor), [P, W]);
    assert.ok(today[0].top > today[1].top, 'Peppermint below Wintermint');
    assert.ok(Math.abs(today[0].top - today[1].bottom - 2) < 0.01, `2px gap (${today[0].top - today[1].bottom})`);
    const hP = today[0].bottom - today[0].top + 1;
    const hW = today[1].bottom - today[1].top + 1;
    assert.ok(Math.abs(hP / hW - 2) < 0.15, `4:2 (${hP}:${hW})`);
    assert.equal(today[0].fill, 'rgb(52, 102, 240)');
    assert.equal(today[1].fill, 'rgb(159, 198, 238)');
    // Dec 13 stacks No flavour on top; Dec 2–7 are all No flavour; Dec 10 all Wintermint.
    assert.deepEqual((await segments(page, 11)).map((s) => s.flavor), [P, W, '']);
    assert.deepEqual((await segments(page, 0)).map((s) => s.flavor), ['']);
    assert.deepEqual((await segments(page, 8)).map((s) => s.flavor), [W]);
    // The legend names every series; the limit is still there.
    assert.deepEqual(await page.locator('.chart-legend li').allInnerTexts(), [P, W, 'No flavour']);
    assert.equal(await text(page.locator('.legend-limit')), 'limit 8');
    assert.equal(await page.locator('svg.chart .limit-line').count(), 1);
    // Short gaps under the days, as before.
    assert.deepEqual(await page.locator('.short-gap-label').allTextContents(), ['2']);
    const label = await page.locator('svg.chart').getAttribute('aria-label');
    assert.match(label, /^Last 14 days: 83 pieces in total \(26 Peppermint, 20 Wintermint, 37 no flavour\), over your limit of 8 on 2 days, 2 short gaps\.$/);
    // Hover: the tip splits the day by flavour.
    await page.locator('.bar-g').nth(13).hover();
    assert.equal(await text(page.locator('.chart-tip')), '6 pieces 4 Peppermint 2 Wintermint 2 short gaps Today');
    // The table view.
    await page.getByText('Show as table').click();
    const cells = await page.locator('.table-view tbody tr').first().locator('td').allInnerTexts();
    assert.deepEqual(cells.map((c) => c.replace(/\s+/g, ' ').trim()), ['Today', '6', '4 Peppermint 2 Wintermint', '2']);
    assert.deepEqual(await page.locator('.table-view thead th').allTextContents(), ['Day', 'Pieces', 'Flavours', 'Short gaps']);
  }],
  ['CSV export has a flavor column', async ({ page }) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
    const csv = await readFile(await download.path(), 'utf8');
    const lines = csv.trim().split('\n');
    assert.equal(lines[0], 'date,time,flavor,note,iso');
    assert.equal(lines.at(-1), `2026-12-15,14:00,Peppermint,,${toronto('2026-12-15', '14:00')}`);
    assert.equal(lines[1], `2026-12-02,08:00,,,${toronto('2026-12-02', '08:00')}`);
    assert.ok(lines.includes(`2026-12-15,10:00,Wintermint,meeting,${toronto('2026-12-15', '10:00')}`));
  }],
  ['a third flavour added later shows up in the switch, which wraps to fit the phone', async ({ browser }) => {
    const db = fakeDb();
    db.settings[0].flavors = [P, W, 'Spearmint'];
    db.settings[0].last_flavor = 'Spearmint';
    const other = await openPage(browser, { db });
    try {
      const { page } = other;
      assert.deepEqual(await hero(page).locator('.seg-label').allTextContents(), [P, W, 'Spearmint']);
      assert.equal(await radio(hero(page), 'Spearmint').isChecked(), true);
      assert.deepEqual(await hero(page).locator('.flavor-badge').allTextContents(), ['P', 'W', 'S']);
      const card = await hero(page).boundingBox();
      for (const box of await hero(page).locator('.seg-option').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
        assert.ok(box.left >= card.x && box.right <= card.x + card.width, 'inside the card');
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'no sideways scroll');
      await page.locator('.new-piece').click();
      await until(page, () => assert.equal([].concat(writes(db, 'pieces')[0]?.body ?? [])[0]?.flavor, 'Spearmint'));
      assert.deepEqual(other.errors, []);
    } finally {
      await other.ctx.close();
    }
  }],
  ['settings saved before flavours (no list) fall back to Peppermint and Wintermint', async ({ browser }) => {
    const db = fakeDb();
    db.settings = [{ user_id: USER_ID, daily_limit: 8, quick_repeat_minutes: 30 }];
    const other = await openPage(browser, { db });
    try {
      assert.deepEqual(await hero(other.page).locator('.seg-label').allTextContents(), [P, W]);
      assert.equal(await radio(hero(other.page), P).isChecked(), true);
    } finally {
      await other.ctx.close();
    }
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
      await fn({ ...t, browser });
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
    const t = await openPage(browser);
    const { page } = t;
    await page.evaluate(() => document.fonts.ready);
    await sleep(400);
    // Viewport shots scrolled to a section (an element shot would stitch the sticky top bar in).
    const shoot = async (selector, name, offset = 76) => {
      await page.locator(selector).evaluate((el, o) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - o), offset);
      await sleep(200);
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };
    await shoot('section.hero', 'flavor-switch');
    await shoot('section[aria-labelledby="hist-h"]', 'flavor-history');
    await shoot('section[aria-labelledby="fig-h"]', 'flavor-figures');
    await shoot('section[aria-labelledby="chart-h"]', 'flavor-chart');
    await page.locator('.bar-g').nth(13).hover();
    await sleep(200);
    await page.screenshot({ path: path.join(SHOTS, 'flavor-chart-tip.png') });
    await page.mouse.move(5, 5);
    await row(dayGroup(page, 'Today'), '10:00 AM').click();
    await sleep(400);
    await page.screenshot({ path: path.join(SHOTS, 'flavor-edit.png') });
    await page.keyboard.press('Escape');
    await t.ctx.close();
    console.log(`  saved screenshots to ${SHOTS}`);
  }
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
