// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: stopwatch;

/*
 * Gum Tracker widget for Scriptable (https://scriptable.app).
 *
 * Small:  today's count vs your limit ("3 / 8"), a progress bar, and a live
 *         "since last piece" timer that ticks without the widget refreshing.
 *         Turns pink once you are over the limit.
 * Medium: the same, plus the 7-day daily average and the change vs the 7 days before.
 * Lock screen (rectangular / circular / inline) shows a compact version.
 *
 * Setup: paste this whole file into a new Scriptable script, name it "Gum" and run it
 * once in the app. It asks for the API URL, your API token and (optionally) the
 * dashboard URL, tests them, and stores them in the iOS Keychain. Run it again any
 * time to preview the widget, update the token after a rotation, or forget the values.
 *
 * No Supabase keys are needed: the widget only calls GET /summary on the "gum" Edge
 * Function with your personal token. The last good response is cached on the phone
 * and shown with a "Stale" mark when the network is unavailable.
 */

const TZ = 'America/Toronto';
const REFRESH_MINUTES = 15;
const KEYS = { url: 'gum.functionUrl', token: 'gum.apiToken', dashboard: 'gum.dashboardUrl' };
const CACHE_FILE = 'gum-widget-cache.json';

// Same palette as the dashboard (apps/web/src/styles.css).
const C = {
  bg: Color.dynamic(new Color('#f3faf7'), new Color('#0b1613')),
  text: Color.dynamic(new Color('#11261f'), new Color('#e5f3ee')),
  muted: Color.dynamic(new Color('#587069'), new Color('#93ada5')),
  mint: new Color('#0f8a71'),
  mintInk: Color.dynamic(new Color('#0b6c58'), new Color('#4fd1ae')),
  mintSoft: Color.dynamic(new Color('#d3f1e7'), new Color('#133b31')),
  pink: new Color('#e0457f'),
  pinkInk: Color.dynamic(new Color('#b8285e'), new Color('#ff86b0')),
  pinkSoft: Color.dynamic(new Color('#fbe0ea'), new Color('#45182b')),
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
    .replace(/\/(summary|log|undo)$/, '');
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

async function fetchSummary(s) {
  const req = new Request(`${s.url}/summary`);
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
    throw new GumError('server', why);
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

function nextRefresh(now) {
  const regular = REFRESH_MINUTES * 60;
  const midnight = secondsToTorontoMidnight(now) + 30;
  return new Date(now.getTime() + Math.min(regular, midnight) * 1000);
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
  return { count, limit, over, last, avg: summary.avg_7d, change, status, stale };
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
  track.backgroundColor = C.mintSoft;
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
  const pill = row.addStack();
  pill.setPadding(2, 7, 2, 7);
  pill.cornerRadius = 8;
  if (vm.stale) {
    pill.backgroundColor = C.pinkSoft;
    addText(pill, vm.stale.kind === 'auth' ? 'Check token' : 'Stale', Font.semiboldRoundedSystemFont(11), C.pinkInk);
  } else {
    pill.backgroundColor = vm.over ? C.pinkSoft : C.mintSoft;
    addText(pill, vm.status, Font.semiboldRoundedSystemFont(11), vm.over ? C.pinkInk : C.mintInk);
  }
}

function addCount(parent, vm) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.bottomAlignContent();
  addText(row, vm.count === null ? '–' : String(vm.count), Font.boldRoundedSystemFont(42), vm.over ? C.pinkInk : C.text, {
    scale: 0.5,
  });
  const lim = row.addStack();
  lim.setPadding(0, 0, 7, 0);
  addText(lim, ` / ${vm.limit}`, Font.semiboldRoundedSystemFont(20), C.muted);
}

function addSince(parent, vm, now) {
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
  addBar(parent, barWidth, vm.count === null ? 0 : vm.count / vm.limit, vm.over ? C.pink : C.mint);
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
  right.backgroundColor = Color.dynamic(new Color('#ffffff'), new Color('#12211d'));
  right.cornerRadius = 14;
  right.setPadding(10, 12, 10, 12);

  addText(right, '7-day average', Font.semiboldRoundedSystemFont(12), C.muted);
  const avgRow = right.addStack();
  avgRow.bottomAlignContent();
  addText(avgRow, fmtAvg(vm.avg), Font.boldRoundedSystemFont(28), C.text);
  const per = avgRow.addStack();
  per.setPadding(0, 0, 4, 0);
  addText(per, vm.avg === null ? '' : ' /day', Font.semiboldRoundedSystemFont(14), C.muted);
  right.addSpacer(6);
  addText(right, 'vs prior 7 days', Font.semiboldRoundedSystemFont(12), C.muted);
  const up = vm.change !== null && Math.round(vm.change) > 0;
  const down = vm.change !== null && Math.round(vm.change) < 0;
  addText(right, fmtChange(vm.change), Font.boldRoundedSystemFont(20), up ? C.pinkInk : down ? C.mintInk : C.text);
  right.addSpacer();
  const foot = vm.stale ? `Offline · as of ${clockTime(vm.stale.at)}` : `Limit ${vm.limit} a day`;
  addText(right, foot, Font.mediumRoundedSystemFont(11), vm.stale ? C.pinkInk : C.muted);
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
  if (vm.last) {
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
  addText(w, 'Gum', Font.boldRoundedSystemFont(17), C.mintInk);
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
  else w = mediumWidget(settings, vm, now); // medium, large, extraLarge, or the in-app default
  w.refreshAfterDate = nextRefresh(now);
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
    menu.addAction('Change URL or token');
    menu.addDestructiveAction('Forget URL and token');
    menu.addCancelAction('Done');
    const choice = await menu.presentSheet();
    if (choice === 0) await (await buildWidget(settings, 'small')).presentSmall();
    else if (choice === 1) await (await buildWidget(settings, 'medium')).presentMedium();
    else if (choice === 2) settings = (await promptSettings(settings)) || settings;
    else if (choice === 3) {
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
