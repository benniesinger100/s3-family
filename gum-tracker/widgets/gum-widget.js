// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: stopwatch;

/*
 * Gum Tracker widget for Scriptable (https://scriptable.app).
 *
 * Small:  today's count vs your limit ("3 / 8"), a progress bar, and a live
 *         "since last piece" timer that ticks without the widget refreshing.
 *         Turns coral once you are over the limit.
 * Medium: the same, plus the 7-day daily average and the change vs the 7 days before.
 * Large:  a mini dashboard: today's count and bar with a live "since last" time,
 *         the last 14 days as bars with a dashed limit line (today highlighted),
 *         the hour-of-day strip for the last 30 days, and your most recent pieces.
 * Short gaps: until N minutes (your "short gap" setting, 30 by default) have passed since the
 *         last piece, the timer turns red and counts down instead: "30-min mark in 18:24".
 *         At the mark it goes back to the normal "since last piece" timer. Medium and large
 *         also show today's short gaps, and large shows each day's count under the 14-day bars.
 * Lock screen (rectangular / circular / inline) shows a compact version.
 * Colours match the dashboard (navy, blue and coral) in dark mode, with a light version.
 *
 * Setup: paste this whole file into a new Scriptable script, name it "Gum" and run it
 * once in the app. It asks for the API URL, your API token and (optionally) the
 * dashboard URL, tests them, and stores them in the iOS Keychain. Run it again any
 * time to preview the widget, update the token after a rotation, or forget the values.
 *
 * No Supabase keys are needed: the widget only calls GET /widget on the "gum" Edge
 * Function with your personal token (falling back to GET /summary if the function is
 * older). The last good response is cached on the phone and shown with a "Stale" mark
 * when the network is unavailable.
 */

const TZ = 'America/Toronto';
const REFRESH_MINUTES = 15;
const KEYS = { url: 'gum.functionUrl', token: 'gum.apiToken', dashboard: 'gum.dashboardUrl' };
const CACHE_FILE = 'gum-widget-cache.json';

// The dashboard's palette (apps/web/src/styles.css) for dark mode, and a light version built
// from the app icon's light-blue field. [light, dark] hex pairs.
const HEX = {
  bg: ['#eaf7ff', '#06101f'],
  card: ['#ffffff', '#0b1d38'],
  text: ['#0b1f3a', '#eaf4ff'],
  muted: ['#4f6584', '#9fb2cc'],
  brandInk: ['#1f55b8', '#8fd3ff'],
  brandSoft: ['#d3e6fa', '#16335f'],
  alertInk: ['#b23a3a', '#ff8f87'],
  alertSoft: ['#fbe3e1', '#3a1b2b'],
};
// Flavour colours in the order of gum.settings.flavors (Peppermint dark blue, Wintermint
// powder blue, two spares), as on the dashboard. In light mode the dark blue goes darker and the
// powder blue a little deeper so it still shows on white; the name always sits beside the dot.
// Unlisted flavours are a warm grey; "No flavour" a dim slate.
const FLAVOR_HEX = [
  ['#1f4bb8', '#3466f0'],
  ['#76b0ee', '#9fc6ee'],
  ['#a8700f', '#c98b1e'],
  ['#8a55c9', '#b27be6'],
];
const FLAVOR_OTHER = ['#807a72', '#8f8a84'];
const FLAVOR_NONE = ['#7a8aa4', '#5d7193'];
const BRAND = '#2f6bd2'; // the gum's vibrant blue: bars, fills
const ALERT = '#c94848'; // coral: over the limit
const dyn = ([light, dark]) => Color.dynamic(new Color(light), new Color(dark));
const C = {
  bg: dyn(HEX.bg),
  card: dyn(HEX.card),
  text: dyn(HEX.text),
  muted: dyn(HEX.muted),
  brand: new Color(BRAND),
  brandInk: dyn(HEX.brandInk),
  brandSoft: dyn(HEX.brandSoft),
  alert: new Color(ALERT),
  alertInk: dyn(HEX.alertInk),
  alertSoft: dyn(HEX.alertSoft),
};

class GumError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // 'offline' | 'auth' | 'server'
  }
}

// ---------------------------------------------------------------- settings

function readSettings() {
  if (!Keychain.contains(KEYS.url) || !Keychain.contains(KEYS.token)) return null;
  const url = Keychain.get(KEYS.url);
  const token = Keychain.get(KEYS.token);
  if (!url || !token) return null;
  const dashboard = Keychain.contains(KEYS.dashboard) ? Keychain.get(KEYS.dashboard) : '';
  return { url, token, dashboard };
}

function saveSettings(s) {
  Keychain.set(KEYS.url, s.url);
  Keychain.set(KEYS.token, s.token);
  if (s.dashboard) Keychain.set(KEYS.dashboard, s.dashboard);
  else if (Keychain.contains(KEYS.dashboard)) Keychain.remove(KEYS.dashboard);
}

function forgetSettings() {
  for (const k of Object.values(KEYS)) if (Keychain.contains(k)) Keychain.remove(k);
  const f = FileManager.local();
  const p = cachePath();
  if (f.fileExists(p)) f.remove(p);
}

function normaliseFunctionUrl(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(summary|widget|log|undo)$/, '');
}

function normaliseDashboardUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

function validateSettings(s) {
  if (!/^https?:\/\/[^/\s]+\/\S+$/i.test(s.url)) {
    return 'The API URL should look like https://<project>.supabase.co/functions/v1/gum';
  }
  if (!s.token || /\s/.test(s.token) || s.token.length < 32) {
    return 'The API token should be the long gum_… value printed by scripts/rotate-token.sh.';
  }
  if (s.dashboard && !/^https?:\/\/[^/\s]+/i.test(s.dashboard)) return 'The dashboard URL does not look like a URL.';
  return '';
}

// ---------------------------------------------------------------- API + cache

/** GET /widget (everything every size needs). Falls back to GET /summary on an older function. */
async function fetchSummary(s) {
  try {
    return await fetchEndpoint(s, 'widget');
  } catch (e) {
    if (e.status === 404) return await fetchEndpoint(s, 'summary');
    throw e;
  }
}

async function fetchEndpoint(s, endpoint) {
  const req = new Request(`${s.url}/${endpoint}`);
  req.method = 'GET';
  req.headers = { Authorization: `Bearer ${s.token}`, Accept: 'application/json' };
  req.timeoutInterval = 12;
  let text;
  try {
    text = await req.loadString();
  } catch (e) {
    throw new GumError('offline', 'Could not reach the Gum API. Are you offline?');
  }
  const status = (req.response && req.response.statusCode) || 0;
  let body = null;
  try {
    body = JSON.parse(text);
  } catch (e) {
    body = null;
  }
  if (status === 401) throw new GumError('auth', 'The API token was rejected. Run the Gum script in Scriptable to update it.');
  if (status === 429) throw new GumError('offline', 'Too many requests right now.');
  if (status < 200 || status >= 300 || !body || typeof body.today_count !== 'number') {
    const why = body && body.message ? body.message : `The API answered with status ${status}. Check the API URL.`;
    const err = new GumError('server', why);
    err.status = status;
    throw err;
  }
  return body;
}

function cachePath() {
  const f = FileManager.local();
  return f.joinPath(f.documentsDirectory(), CACHE_FILE);
}

function readCache() {
  try {
    const f = FileManager.local();
    const p = cachePath();
    if (!f.fileExists(p)) return null;
    const c = JSON.parse(f.readString(p));
    return c && c.summary && typeof c.summary.today_count === 'number' ? c : null;
  } catch (e) {
    return null;
  }
}

function writeCache(summary) {
  try {
    FileManager.local().writeString(cachePath(), JSON.stringify({ fetched_at: new Date().toISOString(), summary }));
  } catch (e) {
    // A cache write failure should never break the widget.
  }
}

/** Live summary, or the cached one marked stale. Throws only when there is nothing to show. */
async function loadSummary(settings) {
  try {
    const summary = await fetchSummary(settings);
    writeCache(summary);
    return { summary, stale: null };
  } catch (e) {
    const cached = readCache();
    if (!cached) throw e;
    return { summary: cached.summary, stale: { kind: e.kind || 'offline', at: new Date(cached.fetched_at) } };
  }
}

// ---------------------------------------------------------------- time helpers

function torontoParts(d) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const o = {};
  for (const p of parts) o[p.type] = p.value;
  return o;
}

function torontoDate(d) {
  try {
    const p = torontoParts(d);
    return `${p.year}-${p.month}-${p.day}`;
  } catch (e) {
    return null;
  }
}

/** Seconds until the next Toronto midnight (when "today" resets). */
function secondsToTorontoMidnight(d) {
  try {
    const p = torontoParts(d);
    return 86400 - (Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second));
  } catch (e) {
    return Infinity;
  }
}

function nextRefresh(now, vm) {
  const regular = REFRESH_MINUTES * 60;
  const midnight = secondsToTorontoMidnight(now) + 30;
  let secs = Math.min(regular, midnight);
  // Ask iOS to redraw right after the N-minute mark, so the red countdown turns back into the
  // normal timer. iOS decides the exact moment; the countdown would show 0:00 and count up if it
  // were late, which is why the label also says when the mark is.
  if (vm && quickActive(vm, now)) secs = Math.min(secs, (vm.quickUntil.getTime() - now.getTime()) / 1000 + 2);
  return new Date(now.getTime() + Math.max(1, secs) * 1000);
}

/** True while the N-minute mark after the last piece is still ahead. */
function quickActive(vm, now) {
  return !!vm.quickUntil && vm.quickUntil.getTime() > now.getTime();
}

function shortGapsText(n) {
  return `${n} short gap${n === 1 ? '' : 's'}`;
}

function clockTime(d) {
  const f = new DateFormatter();
  f.useNoDateStyle();
  f.useShortTimeStyle();
  return f.string(d);
}

// ---------------------------------------------------------------- view model

function viewModel(summary, stale, now) {
  // A cached summary from an earlier Toronto day says nothing about today's count.
  const sameDay = !summary.date || summary.date === torontoDate(now);
  const count = sameDay ? summary.today_count : null;
  const limit = summary.daily_limit;
  const over = count !== null && count > limit;
  const last = summary.last_chewed_at ? new Date(summary.last_chewed_at) : null;
  const change =
    summary.avg_7d === null || summary.avg_prev_7d === null || summary.avg_prev_7d === 0
      ? null
      : ((summary.avg_7d - summary.avg_prev_7d) / summary.avg_prev_7d) * 100;
  let status;
  if (count === null) status = 'today: ?';
  else if (over) status = `${count - limit} over`;
  else if (count === limit) status = 'at limit';
  else status = `${limit - count} left`;
  const today = torontoDate(now);
  const quickUntil = summary.quick_repeat_until ? new Date(summary.quick_repeat_until) : null;
  const shortDays = Array.isArray(summary.short_gaps_14d) ? summary.short_gaps_14d : null;
  // Today's pieces by flavour (absent from an older function, or from an earlier day's cache).
  const flavors = Array.isArray(summary.flavors) ? summary.flavors : [];
  const byFlavor = sameDay && Array.isArray(summary.today_by_flavor) ? summary.today_by_flavor : null;
  return {
    count,
    flavors,
    // Listed flavours always (even at 0); "No flavour" or unlisted ones only when they have pieces.
    split: byFlavor ? byFlavor.filter((c) => c.count > 0 || (c.flavor !== null && flavors.includes(c.flavor))) : null,
    // Short gaps (absent from an older function: then nothing turns red).
    quickMinutes: summary.quick_repeat_minutes || 30,
    quickUntil: quickUntil && !isNaN(quickUntil.getTime()) ? quickUntil : null,
    shortToday: sameDay && typeof summary.short_gaps_today === 'number' ? summary.short_gaps_today : null,
    shortDays,
    limit,
    over,
    last,
    avg: summary.avg_7d,
    change,
    status,
    stale,
    // Large widget extras (absent when the function only answered GET /summary).
    days: Array.isArray(summary.days) ? summary.days : null,
    hours: Array.isArray(summary.hours) && summary.hours.length === 24 ? summary.hours : null,
    hoursDays: summary.hours_days || 30,
    recent: Array.isArray(summary.recent) ? summary.recent : null,
    today,
  };
}

function fmtAvg(v) {
  return v === null || v === undefined ? '–' : v.toFixed(1).replace(/\.0$/, '');
}

function fmtChange(v) {
  if (v === null) return '–';
  const r = Math.round(v);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}%`;
}

// ---------------------------------------------------------------- drawing

function addText(parent, str, font, color, opts = {}) {
  const t = parent.addText(str);
  t.font = font;
  t.textColor = color;
  t.lineLimit = opts.lines || 1;
  t.minimumScaleFactor = opts.scale || 0.6;
  return t;
}

function addBar(parent, width, ratio, color) {
  const h = 6;
  const track = parent.addStack();
  track.size = new Size(width, h);
  track.cornerRadius = h / 2;
  track.backgroundColor = C.brandSoft;
  const filled = Math.round(Math.max(0, Math.min(1, ratio)) * width);
  if (filled > 0) {
    const fill = track.addStack();
    fill.size = new Size(Math.max(h, filled), h);
    fill.cornerRadius = h / 2;
    fill.backgroundColor = color;
  }
  track.addSpacer();
}

function addHeader(parent, vm, label) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addText(row, label, Font.semiboldRoundedSystemFont(13), C.muted);
  row.addSpacer();
  addPill(row, vm);
}

function addPill(parent, vm) {
  const pill = parent.addStack();
  pill.setPadding(2, 7, 2, 7);
  pill.cornerRadius = 8;
  if (vm.stale) {
    pill.backgroundColor = C.alertSoft;
    addText(pill, vm.stale.kind === 'auth' ? 'Check token' : 'Stale', Font.semiboldRoundedSystemFont(11), C.alertInk);
  } else {
    pill.backgroundColor = vm.over ? C.alertSoft : C.brandSoft;
    addText(pill, vm.status, Font.semiboldRoundedSystemFont(11), vm.over ? C.alertInk : C.brandInk);
  }
}

function addCount(parent, vm, size = 42) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.bottomAlignContent();
  addText(row, vm.count === null ? '–' : String(vm.count), Font.boldRoundedSystemFont(size), vm.over ? C.alertInk : C.text, {
    scale: 0.5,
  });
  const lim = row.addStack();
  lim.setPadding(0, 0, Math.round(size / 6), 0);
  addText(lim, ` / ${vm.limit}`, Font.semiboldRoundedSystemFont(Math.round(size / 2.1)), C.muted);
}

/** The red countdown to the N-minute mark: "30-min mark in" over a ticking 18:24. */
function addQuickCountdown(parent, vm, size, align) {
  const label = addText(parent, `${vm.quickMinutes}-min mark in`, Font.semiboldRoundedSystemFont(11), C.alertInk);
  const d = parent.addDate(vm.quickUntil);
  d.applyTimerStyle(); // counts down to the mark without a widget refresh
  d.font = Font.boldRoundedSystemFont(size);
  d.textColor = C.alertInk;
  d.lineLimit = 1;
  d.minimumScaleFactor = 0.6;
  if (align === 'right') {
    label.rightAlignText();
    d.rightAlignText();
  } else d.leftAlignText();
  return d;
}

function addSince(parent, vm, now) {
  if (quickActive(vm, now)) {
    addQuickCountdown(parent, vm, 22);
    return;
  }
  addText(parent, 'since last piece', Font.mediumRoundedSystemFont(11), C.muted);
  if (!vm.last) {
    addText(parent, 'No pieces yet', Font.semiboldRoundedSystemFont(17), C.text);
    return;
  }
  const d = parent.addDate(vm.last);
  // Timer style ticks every second without a widget refresh (H:MM:SS). After a day,
  // a relative style ("1 day, 3 hr") reads better.
  if (now - vm.last < 24 * 3600 * 1000) d.applyTimerStyle();
  else d.applyRelativeStyle();
  d.font = Font.semiboldRoundedSystemFont(22);
  d.textColor = C.text;
  d.lineLimit = 1;
  d.minimumScaleFactor = 0.6;
  d.leftAlignText();
}

/** A flavour's colour: its slot in the list, slate when unlisted, dim slate for none. */
function flavorColor(vm, flavor) {
  const i = flavor === null ? -1 : vm.flavors.indexOf(flavor);
  return dyn(flavor === null ? FLAVOR_NONE : i >= 0 && i < FLAVOR_HEX.length ? FLAVOR_HEX[i] : FLAVOR_OTHER);
}

/** A flavour's name: in full, or its first letter when space is short ("none" for none). */
function flavorName(flavor, short) {
  if (flavor === null) return short ? 'none' : 'No flavour';
  return short ? flavor.slice(0, 1).toUpperCase() : flavor;
}

function addDot(parent, color, size = 8) {
  const dot = parent.addStack();
  dot.size = new Size(size, size);
  dot.cornerRadius = size / 2;
  dot.backgroundColor = color;
  return dot;
}

/** Today's split on one row: "● 4 Peppermint  ● 2 Wintermint" (letters for 3 or more). */
function addSplitRow(parent, vm, fontSize) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  const short = vm.split.length > 2;
  vm.split.forEach((c, i) => {
    if (i) row.addSpacer(short ? 8 : 10);
    addDot(row, flavorColor(vm, c.flavor), 7);
    row.addSpacer(4);
    addText(row, `${c.count} ${flavorName(c.flavor, short)}`, Font.semiboldRoundedSystemFont(fontSize), C.text, { scale: 0.8 });
  });
  return row;
}

/** Today's split as rows: "● Peppermint ··· 4". */
function addSplitRows(parent, vm, fontSize) {
  vm.split.forEach((c, i) => {
    if (i) parent.addSpacer(2);
    const row = parent.addStack();
    row.layoutHorizontally();
    row.centerAlignContent();
    addDot(row, flavorColor(vm, c.flavor), 7);
    row.addSpacer(5);
    addText(row, flavorName(c.flavor, false), Font.semiboldRoundedSystemFont(fontSize), C.text, { scale: 0.8 });
    row.addSpacer();
    addText(row, String(c.count), Font.boldRoundedSystemFont(fontSize), C.text);
  });
}

function baseWidget(settings) {
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  if (settings && settings.dashboard) w.url = settings.dashboard;
  return w;
}

function todayColumn(parent, vm, now, barWidth) {
  addHeader(parent, vm, 'Today');
  parent.addSpacer(2);
  addCount(parent, vm);
  parent.addSpacer(4);
  addBar(parent, barWidth, vm.count === null ? 0 : vm.count / vm.limit, vm.over ? C.alert : C.brand);
  parent.addSpacer();
  addSince(parent, vm, now);
}

function smallWidget(settings, vm, now) {
  const w = baseWidget(settings);
  w.setPadding(15, 15, 15, 15);
  todayColumn(w, vm, now, 120);
  return w;
}

function mediumWidget(settings, vm, now) {
  const w = baseWidget(settings);
  w.setPadding(15, 16, 15, 16);
  const row = w.addStack();
  row.layoutHorizontally();
  row.spacing = 16;

  const left = row.addStack();
  left.layoutVertically();
  left.size = new Size(140, 0);
  todayColumn(left, vm, now, 140);

  const right = row.addStack();
  right.layoutVertically();
  right.backgroundColor = C.card;
  right.cornerRadius = 14;
  right.setPadding(10, 12, 10, 12);

  const up = vm.change !== null && Math.round(vm.change) > 0;
  const down = vm.change !== null && Math.round(vm.change) < 0;
  const changeColor = up ? C.alertInk : down ? C.brandInk : C.text;
  // With today's split (up to 2 rows; letters on one row beyond that), the average and the
  // change share a row.
  if (vm.split && vm.split.length) {
    const titles = right.addStack();
    addText(titles, '7-day average', Font.semiboldRoundedSystemFont(12), C.muted);
    titles.addSpacer();
    addText(titles, 'vs prior', Font.semiboldRoundedSystemFont(12), C.muted);
    const values = right.addStack();
    values.bottomAlignContent();
    addText(values, fmtAvg(vm.avg), Font.boldRoundedSystemFont(24), C.text);
    const per = values.addStack();
    per.setPadding(0, 0, 3, 0);
    addText(per, vm.avg === null ? '' : ' /day', Font.semiboldRoundedSystemFont(13), C.muted);
    values.addSpacer();
    const ch = values.addStack();
    ch.setPadding(0, 0, 2, 0);
    addText(ch, fmtChange(vm.change), Font.boldRoundedSystemFont(17), changeColor);
    right.addSpacer(6);
    if (vm.split.length > 2) addSplitRow(right, vm, 13);
    else addSplitRows(right, vm, 13);
  } else {
    const avgTitle = right.addStack(); // a row with a spacer, so the card fills the width
    addText(avgTitle, '7-day average', Font.semiboldRoundedSystemFont(12), C.muted);
    avgTitle.addSpacer();
    const avgRow = right.addStack();
  avgRow.bottomAlignContent();
    addText(avgRow, fmtAvg(vm.avg), Font.boldRoundedSystemFont(28), C.text);
    const per = avgRow.addStack();
    per.setPadding(0, 0, 4, 0);
    addText(per, vm.avg === null ? '' : ' /day', Font.semiboldRoundedSystemFont(14), C.muted);
    right.addSpacer(4);
    addText(right, 'vs prior 7 days', Font.semiboldRoundedSystemFont(12), C.muted);
    addText(right, fmtChange(vm.change), Font.boldRoundedSystemFont(20), changeColor);
  }
  right.addSpacer();
  if (vm.stale) addText(right, `Offline · as of ${clockTime(vm.stale.at)}`, Font.mediumRoundedSystemFont(11), C.alertInk);
  else if (vm.shortToday !== null) {
    const n = vm.shortToday;
    addText(right, `${shortGapsText(n)} today`, Font.semiboldRoundedSystemFont(12), n > 0 ? C.alertInk : C.muted);
  } else addText(right, `Limit ${vm.limit} a day`, Font.mediumRoundedSystemFont(11), C.muted);
  return w;
}

// ---------------------------------------------------------------- large widget

const LARGE_WIDTH = 306; // content width of a large widget on a 6.1" iPhone (338 pt minus padding)
const RECENT_ROWS = 4;
const CHART_HEIGHT = 54;
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** Weekday (0 = Sunday) of a 'YYYY-MM-DD' date. */
function weekdayOfKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Blend two '#rrggbb' colours: t = 0 gives a, t = 1 gives b. */
function mixHex(a, b, t) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

function sectionTitle(parent, left, right) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addText(row, left, Font.semiboldRoundedSystemFont(12), C.muted);
  row.addSpacer();
  if (right) addText(row, right, Font.mediumRoundedSystemFont(11), C.muted);
  return row;
}

/**
 * The 14-day bars as an image. Images can't follow light/dark mode, so the bars use
 * see-through colours that read on both backgrounds: earlier days are a lighter blue,
 * today is solid, days over the limit are coral. The limit is a dashed line.
 */
function chartImage(days, limit, today, width, height) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, height);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const n = days.length;
  const slot = width / n;
  const barW = Math.min(12, slot - 6);
  const top = 4;
  const yMax = Math.ceil(Math.max(limit, 1, ...days.map((d) => d.count)) * 1.15);
  const y = (v) => top + (height - top) * (1 - v / yMax);

  // Baseline.
  ctx.setFillColor(new Color('#7f93b0', 0.35));
  ctx.fillRect(new Rect(0, height - 1, width, 1));

  days.forEach((d, i) => {
    if (d.count <= 0) return;
    const isToday = d.date === today;
    const over = d.count > limit;
    const x = i * slot + (slot - barW) / 2;
    const t = y(d.count);
    const h = height - t;
    ctx.setFillColor(new Color(over ? ALERT : BRAND, isToday ? 1 : 0.62));
    // One shape (overlapping fills would double the see-through colour): rounded top, square base.
    const r = Math.min(3, h, barW / 2);
    const bar = new Path();
    bar.move(new Point(x, height));
    bar.addLine(new Point(x, t + r));
    bar.addQuadCurve(new Point(x + r, t), new Point(x, t));
    bar.addLine(new Point(x + barW - r, t));
    bar.addQuadCurve(new Point(x + barW, t + r), new Point(x + barW, t));
    bar.addLine(new Point(x + barW, height));
    bar.closeSubpath();
    ctx.addPath(bar);
    ctx.fillPath();
  });

  // Dashed limit line (DrawContext has no dash pattern, so draw the dashes).
  const ly = Math.round(y(limit)) - 0.75;
  ctx.setFillColor(new Color('#7f93b0', 0.95));
  for (let x = 0; x < width; x += 7) ctx.fillRect(new Rect(x, ly, Math.min(4, width - x), 1.5));
  return ctx.getImage();
}

function addChart(parent, vm, width) {
  const avg = vm.avg === null || vm.avg === undefined ? '' : `avg ${fmtAvg(vm.avg)}/day`;
  const change = vm.change === null ? '' : ` · ${fmtChange(vm.change)}`;
  sectionTitle(parent, 'Last 14 days', `${avg}${change}${avg || change ? ' · ' : ''}limit ${vm.limit} ┄`);
  parent.addSpacer(4);
  if (!vm.days) {
    addText(parent, 'Update the gum function to see charts.', Font.mediumRoundedSystemFont(12), C.muted);
    return;
  }
  const img = parent.addImage(chartImage(vm.days, vm.limit, vm.today, width, CHART_HEIGHT));
  img.imageSize = new Size(width, CHART_HEIGHT);
  parent.addSpacer(2);
  const letters = parent.addStack();
  letters.layoutHorizontally();
  const slot = width / vm.days.length;
  for (const d of vm.days) {
    const cell = letters.addStack();
    cell.size = new Size(slot, 12);
    cell.centerAlignContent();
    const isToday = d.date === vm.today;
    const t = addText(
      cell,
      DAY_LETTERS[weekdayOfKey(d.date)],
      isToday ? Font.boldRoundedSystemFont(10) : Font.mediumRoundedSystemFont(10),
      isToday ? C.brandInk : C.muted,
    );
    t.centerAlignText();
  }
  // Each day's short gaps, as small red numbers under the letters (blank for none).
  if (vm.shortDays && vm.shortDays.some((d) => d.count > 0)) {
    const nums = parent.addStack();
    nums.layoutHorizontally();
    for (const d of vm.days) {
      const cell = nums.addStack();
      cell.size = new Size(slot, 11);
      cell.centerAlignContent();
      const hit = vm.shortDays.find((x) => x.date === d.date);
      const t = addText(cell, hit && hit.count > 0 ? String(hit.count) : ' ', Font.boldRoundedSystemFont(9), C.alertInk);
      t.centerAlignText();
    }
  }
}

function addHourStrip(parent, vm, width) {
  const hist = vm.hours;
  let best = -1;
  if (hist) hist.forEach((c, h) => (c > (best < 0 ? 0 : hist[best]) ? (best = h) : null));
  const busiest = best < 0 ? '' : `busiest ${hourName(best)}`;
  sectionTitle(parent, `Time of day · ${vm.hoursDays} days`, busiest);
  parent.addSpacer(4);
  if (!hist) return;
  const gap = 2;
  const cellW = (width - gap * 23) / 24;
  const max = Math.max(...hist, 0);
  const row = parent.addStack();
  row.layoutHorizontally();
  row.spacing = gap;
  hist.forEach((c) => {
    const cell = row.addStack();
    cell.size = new Size(cellW, 12);
    cell.cornerRadius = 3;
    if (!c || !max) cell.backgroundColor = C.brandSoft;
    else {
      // Same ramp as the dashboard: a tint of the track colour up to full blue.
      const t = (14 + (c / max) * 86) / 100;
      cell.backgroundColor = Color.dynamic(new Color(mixHex(HEX.brandSoft[0], BRAND, t)), new Color(mixHex(HEX.brandSoft[1], BRAND, t)));
    }
  });
  parent.addSpacer(2);
  const axis = parent.addStack();
  axis.layoutHorizontally();
  ['12am', '6am', '12pm', '6pm'].forEach((label, i) => {
    const tick = axis.addStack();
    tick.size = new Size(i < 3 ? (cellW + gap) * 6 : 0, 11); // the last one takes what is left
    addText(tick, label, Font.mediumRoundedSystemFont(9), C.muted);
    tick.addSpacer();
  });
}

function hourName(h) {
  const suffix = h < 12 ? 'AM' : 'PM';
  return `${h % 12 === 0 ? 12 : h % 12} ${suffix}`;
}

/** "", "Yesterday" or "Tue" for a piece, relative to today in Toronto. */
function dayTag(iso, now) {
  const key = torontoDate(new Date(iso));
  if (!key || key === torontoDate(now)) return '';
  if (key === torontoDate(new Date(now.getTime() - 24 * 3600 * 1000))) return 'Yesterday';
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(new Date(iso));
  } catch (e) {
    return '';
  }
}

function addRecent(parent, vm, now) {
  const title = sectionTitle(parent, 'Recent', '');
  if (vm.stale) addText(title, `Offline · as of ${clockTime(vm.stale.at)}`, Font.mediumRoundedSystemFont(11), C.alertInk);
  parent.addSpacer(3);
  const tallTop = vm.shortToday !== null || (vm.split && vm.split.length > 0);
  const rows = (vm.recent || []).slice(0, tallTop ? RECENT_ROWS - 1 : RECENT_ROWS);
  if (!rows.length) {
    addText(parent, vm.recent ? 'No pieces yet.' : 'Update the gum function to see recent pieces.', Font.mediumRoundedSystemFont(12), C.muted);
    return;
  }
  rows.forEach((p, i) => {
    if (i) parent.addSpacer(2);
    const row = parent.addStack();
    row.layoutHorizontally();
    row.centerAlignContent();
    const time = row.addStack();
    time.size = new Size(62, 0);
    addText(time, p.time || clockTime(new Date(p.chewed_at)), Font.semiboldRoundedSystemFont(13), C.text);
    time.addSpacer();
    addText(row, p.note || 'No note', Font.regularRoundedSystemFont(13), p.note ? C.text : C.muted, { scale: 0.85 });
    row.addSpacer();
    const tag = dayTag(p.chewed_at, now);
    if (tag) addText(row, ` ${tag}`, Font.mediumRoundedSystemFont(11), C.muted);
  });
}

function largeWidget(settings, vm, now) {
  const w = baseWidget(settings);
  w.setPadding(14, 16, 14, 16);

  // Top: today's count and bar on the left, the live "since last" time on the right.
  const top = w.addStack();
  top.layoutHorizontally();
  const left = top.addStack();
  left.layoutVertically();
  addText(left, 'Today', Font.semiboldRoundedSystemFont(13), C.muted);
  addCount(left, vm, 38);
  left.addSpacer(4);
  addBar(left, 150, vm.count === null ? 0 : vm.count / vm.limit, vm.over ? C.alert : C.brand);
  // Today's split under the bar; then the short-gap line sits on the right, over the timer.
  const split = vm.split && vm.split.length > 0;
  const shortLeft = vm.shortToday !== null && !split;
  if (split) {
    left.addSpacer(5);
    addSplitRow(left, vm, 12);
  } else if (shortLeft) {
    left.addSpacer(4);
    const n = vm.shortToday;
    addText(left, `${shortGapsText(n)} today`, Font.semiboldRoundedSystemFont(11), n > 0 ? C.alertInk : C.muted);
  }
  top.addSpacer();
  const right = top.addStack();
  right.layoutVertically();
  const pillRow = right.addStack();
  pillRow.addSpacer();
  addPill(pillRow, vm);
  right.addSpacer();
  if (vm.shortToday !== null && !shortLeft) {
    const n = vm.shortToday;
    const shortRow = right.addStack();
    shortRow.addSpacer();
    addText(shortRow, `${shortGapsText(n)} today`, Font.semiboldRoundedSystemFont(11), n > 0 ? C.alertInk : C.muted);
    right.addSpacer(3);
  }
  const quick = quickActive(vm, now);
  const sinceLabel = right.addStack();
  sinceLabel.addSpacer();
  if (quick) addText(sinceLabel, `${vm.quickMinutes}-min mark in`, Font.semiboldRoundedSystemFont(11), C.alertInk);
  else addText(sinceLabel, 'since last piece', Font.mediumRoundedSystemFont(11), C.muted);
  const sinceRow = right.addStack();
  sinceRow.addSpacer();
  if (quick) {
    const d = sinceRow.addDate(vm.quickUntil);
    d.applyTimerStyle(); // counts down to the mark
    d.font = Font.boldRoundedSystemFont(22);
    d.textColor = C.alertInk;
    d.lineLimit = 1;
    d.minimumScaleFactor = 0.6;
    d.rightAlignText();
  } else if (vm.last) {
    const d = sinceRow.addDate(vm.last);
    d.applyRelativeStyle(); // "1 hr, 5 min": counts up live without a refresh
    d.font = Font.semiboldRoundedSystemFont(20);
    d.textColor = C.text;
    d.lineLimit = 1;
    d.minimumScaleFactor = 0.6;
    d.rightAlignText();
  } else {
    addText(sinceRow, 'No pieces yet', Font.semiboldRoundedSystemFont(17), C.text);
  }
  // The split or short-gap line under the bar needs a taller top row (and one recent piece fewer).
  const topH = vm.shortToday !== null || split ? 88 : 72;
  right.size = new Size(140, topH);
  top.size = new Size(0, topH);

  w.addSpacer(9);
  addChart(w, vm, LARGE_WIDTH);
  w.addSpacer(9);
  addHourStrip(w, vm, LARGE_WIDTH);
  w.addSpacer(9);
  addRecent(w, vm, now); // says "Offline · as of …" in its title when the data is stale
  w.addSpacer();
  return w;
}

function accessoryWidget(settings, vm, now, family) {
  const w = new ListWidget();
  if (settings && settings.dashboard) w.url = settings.dashboard;
  const count = vm.count === null ? '–' : String(vm.count);
  if (family === 'accessoryInline') {
    w.addText(`Gum ${count}/${vm.limit}${vm.stale ? ' · stale' : ''}`);
    return w;
  }
  if (family === 'accessoryCircular') {
    w.addAccessoryWidgetBackground = true;
    const t = addText(w, count, Font.boldRoundedSystemFont(24), Color.white());
    t.centerAlignText();
    const l = addText(w, `of ${vm.limit}`, Font.semiboldRoundedSystemFont(11), Color.white());
    l.centerAlignText();
    return w;
  }
  // accessoryRectangular: three short lines. The timer gets its own line because
  // iOS stretches timer-style dates to fill their row.
  addText(w, `Gum ${count} / ${vm.limit}${vm.over ? ' · over' : ''}${vm.stale ? ' · stale' : ''}`, Font.boldRoundedSystemFont(15), Color.white());
  if (quickActive(vm, now)) {
    // The lock screen is monochrome, so the words carry the warning.
    const d = w.addDate(vm.quickUntil);
    d.applyTimerStyle();
    d.font = Font.semiboldRoundedSystemFont(15);
    d.textColor = Color.white();
    d.lineLimit = 1;
    d.minimumScaleFactor = 0.7;
    d.leftAlignText();
    addText(w, `to the ${vm.quickMinutes}-min mark`, Font.mediumRoundedSystemFont(12), Color.white());
  } else if (vm.last) {
    const d = w.addDate(vm.last);
    if (now - vm.last < 24 * 3600 * 1000) d.applyTimerStyle();
    else d.applyRelativeStyle();
    d.font = Font.semiboldRoundedSystemFont(15);
    d.textColor = Color.white();
    d.lineLimit = 1;
    d.minimumScaleFactor = 0.7;
    d.leftAlignText();
    addText(w, 'since last piece', Font.mediumRoundedSystemFont(12), Color.white());
  } else {
    addText(w, 'No pieces yet', Font.mediumRoundedSystemFont(13), Color.white());
  }
  return w;
}

function messageWidget(settings, title, message, family, url) {
  if (family && family.startsWith('accessory')) {
    const w = new ListWidget();
    w.addText(`Gum: ${title}`);
    if (url) w.url = url;
    return w;
  }
  const w = baseWidget(settings);
  w.setPadding(15, 15, 15, 15);
  addText(w, 'Gum', Font.boldRoundedSystemFont(17), C.brandInk);
  w.addSpacer(6);
  addText(w, title, Font.semiboldRoundedSystemFont(15), C.text, { lines: 2 });
  w.addSpacer(4);
  addText(w, message, Font.regularRoundedSystemFont(12), C.muted, { lines: 4, scale: 0.8 });
  w.addSpacer();
  if (url) w.url = url;
  return w;
}

async function buildWidget(settings, family, now = new Date()) {
  if (!settings) {
    return messageWidget(null, 'Tap to set up', 'Open Scriptable and run this script to add your API URL and token.', family, URLScheme.forRunningScript());
  }
  let loaded;
  try {
    loaded = await loadSummary(settings);
  } catch (e) {
    const fixUrl = e.kind === 'offline' ? null : URLScheme.forRunningScript();
    const title = e.kind === 'auth' ? 'Token rejected' : e.kind === 'offline' ? 'Offline' : 'Can’t load';
    const w = messageWidget(settings, title, e.message, family, fixUrl);
    w.refreshAfterDate = nextRefresh(now);
    return w;
  }
  const vm = viewModel(loaded.summary, loaded.stale, now);
  let w;
  if (family && family.startsWith('accessory')) w = accessoryWidget(settings, vm, now, family);
  else if (family === 'small') w = smallWidget(settings, vm, now);
  else if (family === 'large' || family === 'extraLarge') w = largeWidget(settings, vm, now);
  else w = mediumWidget(settings, vm, now); // medium, or the in-app default
  w.refreshAfterDate = nextRefresh(now, vm);
  return w;
}

// ---------------------------------------------------------------- in-app setup

async function promptSettings(existing) {
  let draft = { url: existing ? existing.url : '', token: '', dashboard: existing ? existing.dashboard : '' };
  let problem = '';
  for (;;) {
    const a = new Alert();
    a.title = existing ? 'Update Gum settings' : 'Set up the Gum widget';
    a.message =
      (problem ? `⚠️ ${problem}\n\n` : '') +
      'Copy the API URL and dashboard URL from the dashboard ("Phone setup & account"), and paste the token printed by scripts/rotate-token.sh. They are stored in this phone’s Keychain.' +
      (existing ? '\n\nLeave the token empty to keep the current one.' : '');
    a.addTextField('API URL  https://…/functions/v1/gum', draft.url);
    a.addSecureTextField('API token  gum_…', '');
    a.addTextField('Dashboard URL (optional)', draft.dashboard);
    a.addAction('Save');
    a.addCancelAction('Cancel');
    if ((await a.presentAlert()) === -1) return null;

    draft = {
      url: normaliseFunctionUrl(a.textFieldValue(0)),
      token: a.textFieldValue(1).trim() || (existing ? existing.token : ''),
      dashboard: normaliseDashboardUrl(a.textFieldValue(2)),
    };
    problem = validateSettings(draft);
    if (problem) continue;

    try {
      const summary = await fetchSummary(draft);
      saveSettings(draft);
      writeCache(summary);
      const ok = new Alert();
      ok.title = 'Connected';
      ok.message = `${summary.message || `${summary.today_count} today.`}\n\nNow add a Scriptable widget to your home screen, long-press it, choose Edit Widget and pick the "${Script.name()}" script.`;
      ok.addAction('OK');
      await ok.presentAlert();
      return draft;
    } catch (e) {
      if (e.kind !== 'offline') {
        problem = e.message;
        continue;
      }
      const retry = new Alert();
      retry.title = 'Could not reach the API';
      retry.message = `${e.message}\n\nSave these values anyway and let the widget try later?`;
      retry.addAction('Save anyway');
      retry.addAction('Edit');
      retry.addCancelAction('Cancel');
      const choice = await retry.presentAlert();
      if (choice === 0) {
        saveSettings(draft);
        return draft;
      }
      if (choice === -1) return null;
      problem = '';
    }
  }
}

async function runInApp(settings) {
  if (!settings) {
    settings = await promptSettings(null);
    if (!settings) return;
  }
  for (;;) {
    const menu = new Alert();
    menu.title = 'Gum widget';
    menu.message = `Using ${settings.url}`;
    menu.addAction('Preview small widget');
    menu.addAction('Preview medium widget');
    menu.addAction('Preview large widget');
    menu.addAction('Change URL or token');
    menu.addDestructiveAction('Forget URL and token');
    menu.addCancelAction('Done');
    const choice = await menu.presentSheet();
    if (choice === 0) await (await buildWidget(settings, 'small')).presentSmall();
    else if (choice === 1) await (await buildWidget(settings, 'medium')).presentMedium();
    else if (choice === 2) await (await buildWidget(settings, 'large')).presentLarge();
    else if (choice === 3) settings = (await promptSettings(settings)) || settings;
    else if (choice === 4) {
      forgetSettings();
      return;
    } else return;
  }
}

// ---------------------------------------------------------------- entry point

const settings = readSettings();
if (config.runsInWidget) {
  Script.setWidget(await buildWidget(settings, config.widgetFamily));
} else {
  await runInApp(settings);
}
Script.complete();
