#!/usr/bin/env node
// Runs widgets/gum-widget.js in Chromium against a mock of Scriptable's API (scriptable-mock.js),
// checks each layout, and saves PNG previews of every size in light and dark mode.
//
//   npm run widget:preview                 sample data; writes widgets/preview/out/*.png
//   npm run widget:preview -- --sheet docs/widget-preview.png   also the README contact sheet
//   GUM_API_URL=https://<ref>.supabase.co/functions/v1/gum GUM_API_TOKEN_FILE=path/to/token \
//     npm run widget:preview -- --live      calls the deployed function with your token
//
// In --live mode the token never enters the page: the widget's Keychain holds a placeholder that
// is swapped for the real token when Node makes the request. GUM_API_TOKEN works too.
// Scenarios: each size with fresh data, the "Stale" fallback from the widget's own cache with
// the network down, and an older function without GET /widget (falls back to GET /summary).
//
// Needs Playwright and its Chromium, found locally or globally (see apps/web/e2e).
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const SOURCE = fs.readFileSync(path.join(root, 'widgets/gum-widget.js'), 'utf8');
const MOCK = fs.readFileSync(path.join(here, 'scriptable-mock.js'), 'utf8');
const font = (f) => fs.readFileSync(path.join(root, 'apps/web/public/fonts', f)).toString('base64');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const LIVE = flag('--live');
const OUT = path.resolve(opt('--out', path.join(here, 'out')));
const SHEET = opt('--sheet', null);
const DASHBOARD = 'https://gum-tracker.example/';
const SAMPLE_URL = 'https://sample.invalid/functions/v1/gum';
const TOKEN_PLACEHOLDER = 'gum_preview_token_placeholder_0000000000000000';
const TZ = 'America/Toronto';

// iPhone 6.1" / 6.3" widget sizes in points.
const SIZES = { small: [158, 158], medium: [338, 158], large: [338, 354] };
const FAMILIES = Object.keys(SIZES);
const APPEARANCES = ['light', 'dark'];

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  try {
    return req('playwright');
  } catch {
    return req(path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
  }
}

// ------------------------------------------------------------------ data sources

function readToken() {
  if (process.env.GUM_API_TOKEN) return process.env.GUM_API_TOKEN.trim();
  const file = process.env.GUM_API_TOKEN_FILE;
  if (file) return fs.readFileSync(file, 'utf8').trim();
  throw new Error('--live needs GUM_API_TOKEN or GUM_API_TOKEN_FILE');
}

const dateKey = (d) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const clock = (d) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(d);

/** A plausible GET /widget answer, relative to now (variant 'over' is above the limit today). */
function sampleWidget(now, variant) {
  const today = dateKey(now);
  const [y, m, d] = today.split('-').map(Number);
  const counts = [7, 6, 8, 9, 5, 6, 7, 4, 6, 5, 7, 10, 6, variant === 'over' ? 9 : 6];
  const days = counts.map((count, i) => ({
    date: new Date(Date.UTC(y, m - 1, d - 13 + i, 12)).toISOString().slice(0, 10),
    count,
  }));
  const hours = [0, 0, 0, 0, 0, 0, 1, 3, 6, 9, 14, 11, 8, 12, 15, 13, 10, 9, 7, 8, 6, 4, 2, 1];
  const ago = [variant === 'quick' ? 20.5 : 52, 140, 255, 410, 1150].map((min) => new Date(now.getTime() - min * 60000));
  const gaps = [1, 0, 2, 0, 0, 1, 0, 0, 3, 0, 1, 2, 0, variant === 'quick' ? 2 : 1];
  const notes = ['after lunch', null, 'meeting', 'driving', 'after dinner'];
  const tastes = ['Wintermint', 'Peppermint', 'Peppermint', 'Wintermint', null];
  const recent = ago.map((t, i) => {
    const k = dateKey(t);
    return {
      chewed_at: t.toISOString(),
      time: clock(t),
      day: k === today ? 'Today' : 'Yesterday',
      note: notes[i],
      flavor: tastes[i],
    };
  });
  const todayCount = counts[13];
  // Today's split: 4 Peppermint + 2 Wintermint; over the limit, one piece has no flavour.
  const flavors = ['Peppermint', 'Wintermint'];
  const split = (n, i) => {
    const out = [
      { flavor: 'Peppermint', count: Math.ceil(n * 0.6) },
      { flavor: 'Wintermint', count: n - Math.ceil(n * 0.6) },
    ];
    if (variant === 'over' && i === 13) {
      out[0].count -= 1;
      out.push({ flavor: null, count: 1 });
    }
    return out;
  };
  return {
    date: today,
    today_count: todayCount,
    daily_limit: 8,
    remaining: Math.max(0, 8 - todayCount),
    over_limit: todayCount > 8,
    last_chewed_at: ago[0].toISOString(),
    avg_7d: 6.1,
    avg_prev_7d: 6.9,
    days,
    hours,
    hours_days: 30,
    recent,
    quick_repeat_minutes: 30,
    short_gaps_today: gaps[13],
    shortest_gap_today_ms: 12 * 60000,
    short_gaps_14d: days.map((d, i) => ({ date: d.date, count: gaps[i] })),
    quick_repeat_until: variant === 'quick' ? new Date(ago[0].getTime() + 30 * 60000).toISOString() : null,
    flavors,
    last_flavor: 'Wintermint',
    today_by_flavor: split(todayCount, 13),
    flavors_14d: days.map((d, i) => ({ ...d, by_flavor: split(d.count, i) })),
    message: `Logged Wintermint. ${todayCount} today.`,
  };
}

const SUMMARY_FIELDS = [
  'date', 'today_count', 'daily_limit', 'remaining', 'over_limit', 'last_chewed_at', 'avg_7d', 'avg_prev_7d', 'message',
  'quick_repeat_minutes', 'short_gaps_today', 'shortest_gap_today_ms', 'short_gaps_14d', 'quick_repeat_until',
  'flavors', 'last_flavor', 'today_by_flavor', 'flavors_14d', 'flavor_stats',
];

/**
 * The page's network. `mode`: 'ok' answers normally, 'offline' fails every request, 'no-widget'
 * behaves like an older function that has no GET /widget.
 */
function makeFetcher({ live, token, variant, log }) {
  return async (mode, url, method, headers) => {
    const endpoint = new URL(url).pathname.split('/').pop();
    log.push(`${method} /${endpoint}${mode === 'ok' ? '' : ` (${mode})`}`);
    if (mode === 'offline') return { error: 'The Internet connection appears to be offline.' };
    if (mode === 'no-widget' && endpoint === 'widget') return { status: 404, text: JSON.stringify({ error: 'not_found' }) };
    if (!live) {
      const body = sampleWidget(new Date(), variant);
      if (endpoint === 'summary') return { status: 200, text: JSON.stringify(Object.fromEntries(SUMMARY_FIELDS.map((k) => [k, body[k]]))) };
      if (endpoint === 'widget') return { status: 200, text: JSON.stringify(body) };
      return { status: 404, text: '{}' };
    }
    const auth = String(headers.Authorization || '');
    assert.equal(auth, `Bearer ${TOKEN_PLACEHOLDER}`, 'the widget sent an unexpected Authorization header');
    try {
      const res = await fetch(url, { method, headers: { ...headers, Authorization: `Bearer ${token}` } });
      return { status: res.status, text: await res.text() };
    } catch (e) {
      return { error: String(e.message || e) };
    }
  };
}

// ------------------------------------------------------------------ page

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Rounded"; src: url(data:font/woff2;base64,${font('fredoka.woff2')}) format("woff2"); font-weight: 300 700; }
@font-face { font-family: "Text"; src: url(data:font/woff2;base64,${font('nunito-sans.woff2')}) format("woff2"); font-weight: 200 1000; }
html, body { margin: 0; background: transparent; }
#frame { display: inline-block; padding: 12px; }
.w-widget { box-sizing: border-box; overflow: hidden; border-radius: 22px; }
</style></head><body><div id="frame"></div></body></html>`;

async function renderOne(context, { family, appearance, mode, files, fetcher }) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await page.exposeFunction('__fetch', (url, method, headers) => fetcher(mode, url, method, headers));
  await page.setContent(PAGE);
  await page.evaluate(
    ({ appearance, keychain, files }) => {
      window.__appearance = appearance;
      window.__keychain = keychain;
      window.__files = files;
    },
    {
      appearance,
      keychain: { 'gum.functionUrl': LIVE ? process.env.GUM_API_URL : SAMPLE_URL, 'gum.apiToken': TOKEN_PLACEHOLDER, 'gum.dashboardUrl': DASHBOARD },
      files,
    },
  );
  await page.addScriptTag({ content: MOCK });
  await page.evaluate(() => document.fonts.ready);
  const [w, h] = SIZES[family];
  const result = await page.evaluate(
    async ({ source, family, w, h }) => {
      const frame = document.getElementById('frame');
      const box = document.createElement('div');
      box.style.width = `${w}px`;
      box.style.height = `${h}px`;
      box.style.display = 'flex';
      frame.appendChild(box);
      const info = await window.__runWidget(source, family, box);
      const el = box.firstElementChild;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      // Content must stay inside the widget's padding: on the phone, anything more is squeezed or cut.
      const outer = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const r = {
        left: outer.left + parseFloat(cs.paddingLeft),
        top: outer.top + parseFloat(cs.paddingTop),
        right: outer.right - parseFloat(cs.paddingRight),
        bottom: outer.bottom - parseFloat(cs.paddingBottom),
      };
      const outside = [...el.querySelectorAll('*')].filter((n) => {
        const b = n.getBoundingClientRect();
        return b.width && b.height && (b.left < r.left - 0.5 || b.top < r.top - 0.5 || b.right > r.right + 0.5 || b.bottom > r.bottom + 0.5);
      });
      const cut = [...el.querySelectorAll('.w-text')].filter((t) => t.scrollWidth > t.clientWidth + 0.5).map((t) => t.textContent);
      // Text that collides with other text (fixed-size stacks can let content spill over a neighbour).
      const texts = [...el.querySelectorAll('.w-text, .w-date')].filter((t) => t.textContent.trim());
      const overlaps = [];
      for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i].getBoundingClientRect();
          const b = texts[j].getBoundingClientRect();
          const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (x > 1 && y > 1) overlaps.push(`"${texts[i].textContent.trim().slice(0, 20)}" / "${texts[j].textContent.trim().slice(0, 20)}"`);
        }
      }
      return {
        ...info,
        text: el.innerText.replace(/\s+/g, ' ').trim(),
        images: el.querySelectorAll('img').length,
        // Flavour dots: 7pt round stacks.
        dots: [...el.querySelectorAll('*')].filter((n) => {
          const b = n.getBoundingClientRect();
          return Math.abs(b.width - 7) < 0.5 && Math.abs(b.height - 7) < 0.5 && getComputedStyle(n).borderRadius !== '0px';
        }).length,
        outside: outside.map((n) => {
          const b = n.getBoundingClientRect();
          const by = Math.max(r.left - b.left, r.top - b.top, b.right - r.right, b.bottom - r.bottom).toFixed(1);
          return `${n.className || n.tagName.toLowerCase()} "${(n.textContent || '').slice(0, 20)}" by ${by}pt`;
        }),
        cut,
        overlaps,
        files: window.__files,
        warnings: window.__warnings,
      };
    },
    { source: SOURCE, family, w, h },
  );
  const shot = await page.locator('#frame > div > .w-widget').screenshot({ omitBackground: true });
  await page.close();
  return { ...result, errors, shot };
}

// ------------------------------------------------------------------ run

const { chromium } = loadPlaywright();
const token = LIVE ? readToken() : null;
if (LIVE && !process.env.GUM_API_URL) throw new Error('--live needs GUM_API_URL');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const checks = [];
const check = (name, fn) => {
  try {
    fn();
    checks.push(`ok   ${name}`);
  } catch (e) {
    checks.push(`FAIL ${name}: ${e.message.split('\n')[0]}`);
  }
};
const shots = {};

try {
  for (const appearance of APPEARANCES) {
    const context = await browser.newContext({ deviceScaleFactor: 2, timezoneId: TZ, colorScheme: appearance });
    const variants = LIVE ? ['live'] : ['normal', 'over', 'quick'];
    for (const variant of variants) {
      for (const family of FAMILIES) {
        const log = [];
        const fetcher = makeFetcher({ live: LIVE, token, variant, log });
        const fresh = await renderOne(context, { family, appearance, mode: 'ok', files: {}, fetcher });
        const name = `${family}-${appearance}${variant === 'over' || variant === 'quick' ? `-${variant}` : ''}`;
        fs.writeFileSync(path.join(OUT, `${name}.png`), fresh.shot);
        shots[name] = fresh.shot;
        check(`${name}: no script errors`, () => assert.deepEqual(fresh.errors, [], fresh.errors.join('; ')));
        check(`${name}: calls GET /widget once`, () => assert.deepEqual(log, ['GET /widget']));
        check(`${name}: fits the widget`, () => assert.deepEqual(fresh.outside, [], fresh.outside.join('; ')));
        check(`${name}: no truncated text`, () => assert.deepEqual(fresh.cut, [], fresh.cut.join('; ')));
        check(`${name}: no overlapping text`, () => assert.deepEqual(fresh.overlaps, [], fresh.overlaps.join('; ')));
        check(`${name}: opens the dashboard`, () => assert.equal(fresh.url, DASHBOARD));
        check(`${name}: shows today's count`, () => assert.match(fresh.text, /\d+ \/ \d+/));
        check(`${name}: no "Stale" mark`, () => assert.doesNotMatch(fresh.text, /Stale|Offline/));
        if (family === 'large') {
          check(`${name}: chart image and sections`, () => {
            assert.equal(fresh.images, 1);
            const timer = variant === 'quick' ? '30-min mark in' : 'since last piece';
            for (const s of ['Last 14 days', 'Time of day', 'Recent', timer]) assert.ok(fresh.text.includes(s), s);
          });
        }
        if (variant === 'quick') {
          check(`${name}: red countdown to the 30-min mark`, () => {
            assert.match(fresh.text, /30-min mark in/);
            assert.match(fresh.text, /\b9:[23]\d\b/);
            assert.doesNotMatch(fresh.text, /since last piece/);
          });
          check(`${name}: refreshes right after the mark`, () => {
            const mins = (Date.parse(fresh.refreshAfter) - Date.now()) / 60000;
            assert.ok(mins > 9.4 && mins < 9.6, `refreshAfterDate in ${mins.toFixed(1)} min`);
          });
        } else if (variant === 'normal' && LIVE === false) {
          check(`${name}: normal timer, no countdown`, () => {
            assert.match(fresh.text, /since last piece/);
            assert.doesNotMatch(fresh.text, /min mark in/);
          });
        }
        if (family !== 'small' && !LIVE) {
          check(`${name}: shows today's short gaps`, () => assert.match(fresh.text, /\d short gaps? today/));
          check(`${name}: shows today's split by flavour`, () => {
            if (variant === 'over') {
              // Three flavours (one piece has none): letters on one row, still with counts.
              assert.match(fresh.text, /5 P 3 W 1 none/);
            } else if (family === 'medium') {
              assert.match(fresh.text, /Peppermint 4 Wintermint 2/);
            } else {
              assert.match(fresh.text, /4 Peppermint 2 Wintermint/);
            }
            assert.equal(fresh.dots, variant === 'over' ? 3 : 2, 'a coloured dot per flavour');
          });
        }
        if (family === 'small') check(`${name}: no split (no room)`, () => assert.doesNotMatch(fresh.text, /Peppermint|Wintermint/));
        if (variant === 'over' || variant === 'quick') continue;

        // Offline: the widget's own cache from the run above, marked stale.
        const cache = Object.keys(fresh.files).find((p) => p.endsWith('gum-widget-cache.json'));
        check(`${name}: caches the response`, () => assert.ok(cache));
        const stale = await renderOne(context, { family, appearance, mode: 'offline', files: fresh.files, fetcher });
        fs.writeFileSync(path.join(OUT, `${name}-stale.png`), stale.shot);
        shots[`${name}-stale`] = stale.shot;
        check(`${name}-stale: shows cached data marked "Stale"`, () => {
          assert.deepEqual(stale.errors, [], stale.errors.join('; '));
          assert.match(stale.text, /Stale/);
          assert.match(stale.text, /\d+ \/ \d+/);
          assert.deepEqual(stale.outside, [], stale.outside.join('; '));
        });

        // An older function without GET /widget: falls back to GET /summary.
        if (family === 'large') {
          log.length = 0;
          const old = await renderOne(context, { family, appearance, mode: 'no-widget', files: {}, fetcher });
          check(`${name}-fallback: falls back to GET /summary`, () => {
            assert.deepEqual(old.errors, [], old.errors.join('; '));
            assert.deepEqual(log, ['GET /widget (no-widget)', 'GET /summary (no-widget)']);
            assert.match(old.text, /\d+ \/ \d+/);
            assert.match(old.text, /Update the gum function/);
            assert.match(old.text, /4 Peppermint 2 Wintermint/, "GET /summary carries today's split too");
            assert.deepEqual(old.outside, [], old.outside.join('; '));
          });
        }
      }
    }
    await context.close();
  }

  if (SHEET) await contactSheet(path.resolve(SHEET));
} finally {
  await browser.close();
}

console.log(checks.join('\n'));
console.log(`\nPreviews in ${path.relative(process.cwd(), OUT) || '.'}/`);
const failed = checks.filter((c) => c.startsWith('FAIL')).length;
if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}

/** README image: light and dark columns of small, medium and large over a plain wallpaper. */
async function contactSheet(file) {
  const img = (name) => `<img src="data:image/png;base64,${shots[name].toString('base64')}">`;
  const col = (a, title) => `
    <div class="col ${a}"><div class="label">${title}</div>
      <div class="row">${img(`small-${a}`)}${img(shots[`small-${a}-quick`] ? `small-${a}-quick` : `small-${a}-stale`)}</div>
      ${img(shots[`medium-${a}-quick`] ? `medium-${a}-quick` : `medium-${a}`)}
      ${img(`large-${a}`)}
    </div>`;
  const html = `<!doctype html><html><head><style>
    body { margin: 0; font: 600 15px -apple-system, "Segoe UI", sans-serif; }
    .sheet { display: inline-flex; }
    .col { display: flex; flex-direction: column; gap: 18px; padding: 16px 20px 24px; }
    .col img { display: block; width: 338px; }
    .row { display: flex; gap: 22px; }
    .row img { width: 158px; }
    .light { background: linear-gradient(160deg, #cfe2f5, #9ec3ea); color: #12324f; }
    .dark { background: linear-gradient(160deg, #18263c, #05080f); color: #c9d7ea; }
    .label { margin: 0 2px -8px; }
  </style></head><body><div class="sheet">${col('light', 'Light')}${col('dark', 'Dark')}</div></body></html>`;
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  await page.setContent(html);
  await page.locator('.sheet').screenshot({ path: file });
  await page.close();
  checks.push(`ok   contact sheet written to ${path.relative(process.cwd(), file)}`);
}
