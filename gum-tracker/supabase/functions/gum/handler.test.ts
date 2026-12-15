import { beforeEach, describe, expect, it } from 'vitest';
import { createHandler, logSource, routeOf, timingSafeEqualStr, type GumStore, type PieceRow } from './handler.ts';

const TOKEN = 'gum_' + 'a'.repeat(60);
const OWNER = '11111111-2222-4333-8444-555555555555';
const ORIGIN = 'https://gum.example.app';
const BASE = 'http://localhost/functions/v1/gum';

interface Row extends PieceRow {
  user_id: string;
  created_at: number;
  source?: 'tap' | 'backfill' | 'import';
}

const LIST = ['Peppermint', 'Wintermint'];

function memoryStore(clock: { now: number }) {
  const rows: Row[] = [];
  let seq = 0;
  let limit: number | null = null;
  let quick: number | null = null;
  // The settings row as PostgREST returns it: null until a setting is saved, then with the
  // column defaults (flavors = Peppermint, Wintermint; last_flavor = null).
  let row: { flavors: string[]; last_flavor: string | null } | null = null;
  const flavorWrites: string[] = [];
  const rate = { allowed: true, retry: 17, throws: false, calls: 0, lastFlavorThrows: false };
  const store: GumStore = {
    async getSettings() {
      return limit === null && quick === null && row === null
        ? null
        : { daily_limit: limit, quick_repeat_minutes: quick, flavors: row?.flavors ?? LIST, last_flavor: row?.last_flavor ?? null };
    },
    async setLastFlavor(_userId, flavor) {
      if (rate.lastFlavorThrows) throw new Error('settings write failed');
      flavorWrites.push(flavor);
      row = { flavors: row?.flavors ?? LIST, last_flavor: flavor };
    },
    async listPiecesSince(userId, since) {
      return rows
        .filter((r) => r.user_id === userId && r.chewed_at >= since)
        .sort((a, b) => a.chewed_at.localeCompare(b.chewed_at))
        .map((r) => ({ chewed_at: r.chewed_at, source: r.source ?? null, flavor: r.flavor ?? null }));
    },
    async firstChewedAt(userId) {
      return rows.filter((r) => r.user_id === userId).map((r) => r.chewed_at).sort()[0] ?? null;
    },
    async lastChewedAt(userId) {
      return rows.filter((r) => r.user_id === userId).map((r) => r.chewed_at).sort().pop() ?? null;
    },
    async listRecent(userId, n) {
      return rows
        .filter((r) => r.user_id === userId)
        .sort((x, y) => y.chewed_at.localeCompare(x.chewed_at) || y.id.localeCompare(x.id))
        .slice(0, n)
        .map(({ id, chewed_at, note, flavor }) => ({ id, chewed_at, note, flavor: flavor ?? null }));
    },
    async insertPieces(userId, input) {
      const created = input.map((r) => ({ ...r, id: `p${++seq}`, user_id: userId, created_at: clock.now }));
      rows.push(...created);
      return created.map(({ id, chewed_at, note, flavor }) => ({ id, chewed_at, note, flavor }));
    },
    async deleteLatestLoggedSince(userId, since) {
      const sinceMs = Date.parse(since);
      const cands = rows
        .filter((r) => r.user_id === userId && r.created_at >= sinceMs)
        .sort((a, b) => b.created_at - a.created_at || b.chewed_at.localeCompare(a.chewed_at));
      const hit = cands[0];
      if (!hit) return null;
      rows.splice(rows.indexOf(hit), 1);
      return { id: hit.id, chewed_at: hit.chewed_at, note: hit.note, flavor: hit.flavor ?? null };
    },
    async rateLimitHit() {
      rate.calls++;
      if (rate.throws) throw new Error('db down');
      return { allowed: rate.allowed, retryAfterSeconds: rate.retry };
    },
  };
  return {
    store,
    rows,
    rate,
    flavorWrites,
    setLimit: (n: number | null) => (limit = n),
    setQuick: (n: number | null) => (quick = n),
    setFlavors: (flavors: string[], last: string | null = null) => (row = { flavors, last_flavor: last }),
  };
}

function setup(overrides: Partial<Parameters<typeof createHandler>[0]> = {}) {
  const clock = { now: Date.parse('2026-12-10T17:00:00Z') }; // noon in Toronto
  const mem = memoryStore(clock);
  const handle = createHandler({
    store: mem.store,
    apiToken: TOKEN,
    ownerUserId: OWNER,
    allowedOrigins: [ORIGIN, 'http://localhost:5173'],
    now: () => clock.now,
    log: () => {},
    ...overrides,
  });
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await handle(
      new Request(BASE + path, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      }),
    );
    const text = await res.text();
    return { res, status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { clock, mem, handle, call };
}

describe('auth', () => {
  it('rejects a missing or wrong token with 401 JSON', async () => {
    const { call } = setup();
    const none = await call('GET', '/summary', undefined, { authorization: '' });
    expect(none.status).toBe(401);
    expect(none.body.error).toBe('unauthorized');
    expect(none.res.headers.get('www-authenticate')).toBe('Bearer');
    const wrong = await call('GET', '/summary', undefined, { authorization: 'Bearer nope' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.message).toBe('Invalid token.');
    const prefix = await call('GET', '/summary', undefined, { authorization: `Bearer ${TOKEN.slice(0, -1)}` });
    expect(prefix.status).toBe(401);
  });

  it('refuses to run with a missing or weak server token', async () => {
    for (const apiToken of [undefined, '', 'short']) {
      const { call } = setup({ apiToken });
      const r = await call('GET', '/summary', undefined, { authorization: 'Bearer short' });
      expect(r.status).toBe(500);
      expect(r.body.error).toBe('server_misconfigured');
    }
    const { call } = setup({ ownerUserId: 'not-a-uuid' });
    expect((await call('GET', '/summary')).status).toBe(500);
  });

  it('compares tokens correctly', async () => {
    expect(await timingSafeEqualStr('abc', 'abc')).toBe(true);
    expect(await timingSafeEqualStr('abc', 'abd')).toBe(false);
    expect(await timingSafeEqualStr('abc', 'abcd')).toBe(false);
  });
});

describe('POST /log', () => {
  it('logs one piece with an empty body and returns the summary', async () => {
    const { call, mem } = setup();
    const r = await call('POST', '/log', {});
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      date: '2026-12-10',
      today_count: 1,
      daily_limit: 8,
      remaining: 7,
      over_limit: false,
      last_chewed_at: '2026-12-10T17:00:00.000Z',
      avg_7d: null,
      avg_prev_7d: null,
      message: 'Logged Peppermint. 1 today (7 left).',
    });
    expect(r.body.logged).toHaveLength(1);
    expect(mem.rows[0].user_id).toBe(OWNER);
  });

  it('accepts no body at all (Shortcuts sometimes sends none)', async () => {
    const { call } = setup();
    expect((await call('POST', '/log')).status).toBe(201);
  });

  it('staggers multiple pieces a minute apart and applies the note', async () => {
    const { call } = setup();
    const r = await call('POST', '/log', { count: 3, note: ' walk ' });
    expect(r.status).toBe(201);
    expect(r.body.logged.map((p: PieceRow) => p.chewed_at)).toEqual([
      '2026-12-10T17:00:00.000Z',
      '2026-12-10T16:59:00.000Z',
      '2026-12-10T16:58:00.000Z',
    ]);
    expect(r.body.logged.every((p: PieceRow) => p.note === 'walk')).toBe(true);
    expect(r.body.message).toBe('Logged 3 Peppermint pieces. 3 today (5 left).');
  });

  it('back-dates to an earlier day and says so', async () => {
    const { call } = setup();
    const r = await call('POST', '/log', { chewed_at: '2026-12-09T15:00:00-05:00' });
    expect(r.status).toBe(201);
    expect(r.body.today_count).toBe(0);
    expect(r.body.message).toBe('Logged Peppermint for Wed, Dec 9. 0 today (8 left).');
  });

  it('rejects a time more than a minute ahead with 400', async () => {
    const { call, mem } = setup();
    const r = await call('POST', '/log', { chewed_at: '2026-12-10T17:05:00Z' });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ error: 'future_chewed_at', field: 'chewed_at' });
    expect(mem.rows).toHaveLength(0);
  });

  it('rejects bad JSON, bad counts and long notes with clear messages', async () => {
    const { call } = setup();
    expect((await call('POST', '/log', '{nope')).body.error).toBe('invalid_json');
    expect((await call('POST', '/log', { count: 11 })).body.error).toBe('invalid_count');
    expect((await call('POST', '/log', { note: 'x'.repeat(141) })).body.error).toBe('invalid_note');
  });

  it('reports going over the limit', async () => {
    const { call, mem } = setup();
    mem.setLimit(2);
    await call('POST', '/log', { count: 2 });
    const r = await call('POST', '/log', {});
    expect(r.body).toMatchObject({ today_count: 3, remaining: 0, over_limit: true });
    expect(r.body.message).toBe('Logged Peppermint. 3 today (1 over your limit of 2).');
  });
});

describe('GET /summary', () => {
  it('returns the summary fields', async () => {
    const { call, clock } = setup();
    await call('POST', '/log', {});
    clock.now += 42 * 60_000;
    const r = await call('GET', '/summary');
    expect(r.status).toBe(200);
    expect(Object.keys(r.body)).toEqual(
      expect.arrayContaining(['today_count', 'daily_limit', 'remaining', 'over_limit', 'last_chewed_at', 'avg_7d', 'avg_prev_7d']),
    );
    expect(r.body.message).toBe('1 today (7 left). Last piece 42 min ago.');
    expect(r.res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /widget', () => {
  it('returns everything the large widget needs in one call', async () => {
    const { call, clock, mem } = setup();
    mem.setLimit(5);
    await call('POST', '/log', { count: 2, note: 'after lunch' }); // two pieces around noon today
    await call('POST', '/log', { chewed_at: '2026-12-09T22:00:00-05:00' }); // 10 PM yesterday
    await call('POST', '/log', { chewed_at: '2026-11-20T08:15:00-05:00', note: 'old' }); // 20 days ago, 8 AM
    clock.now += 5 * 60_000;
    const r = await call('GET', '/widget');
    expect(r.status).toBe(200);
    expect(r.res.headers.get('cache-control')).toBe('no-store');
    const w = r.body;
    expect(w).toMatchObject({ date: '2026-12-10', today_count: 2, daily_limit: 5, remaining: 3, over_limit: false, hours_days: 30 });
    expect(w.last_chewed_at).toBe(w.recent[0].chewed_at);
    expect(Object.keys(w)).toEqual(expect.arrayContaining(['avg_7d', 'avg_prev_7d', 'days', 'hours', 'recent', 'message']));
    expect(w.days).toHaveLength(14);
    expect(w.days.at(-1)).toEqual({ date: '2026-12-10', count: 2 });
    expect(w.days.at(-2)).toEqual({ date: '2026-12-09', count: 1 });
    expect(w.hours).toHaveLength(24);
    expect(w.hours[22]).toBe(1);
    expect(w.hours[8]).toBe(1);
    expect(w.hours.reduce((a: number, b: number) => a + b, 0)).toBe(4);
    expect(w.recent).toHaveLength(4);
    expect(w.recent[0]).toMatchObject({ day: 'Today', note: 'after lunch' });
    expect(w.recent[2]).toMatchObject({ day: 'Yesterday', time: '10:00 PM', note: null });
    expect(w.recent[3]).toMatchObject({ day: 'Fri, Nov 20', time: '8:15 AM', note: 'old' });
    expect(w.message).toBe('2 today (3 left). Last piece 5 min ago.');
  });

  it('caps recent pieces at 5 and works with no pieces at all', async () => {
    const empty = await setup().call('GET', '/widget');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ today_count: 0, last_chewed_at: null, recent: [] });
    expect(empty.body.message).toBe('0 today (8 left). No pieces logged yet.');

    const { call } = setup();
    await call('POST', '/log', { count: 7 });
    expect((await call('GET', '/widget')).body.recent).toHaveLength(5);
  });

  it('uses the same token check and rate limit as the other endpoints', async () => {
    const { call, mem } = setup();
    expect((await call('GET', '/widget', undefined, { authorization: 'Bearer wrong' })).status).toBe(401);
    expect(mem.rate.calls).toBe(0);
    await call('GET', '/widget');
    expect(mem.rate.calls).toBe(1);
    mem.rate.allowed = false;
    const limited = await call('GET', '/widget');
    expect(limited.status).toBe(429);
    expect(limited.res.headers.get('retry-after')).toBe('17');
    const post = await call('POST', '/widget');
    expect(post.status).toBe(405);
    expect(post.res.headers.get('allow')).toBe('GET, OPTIONS');
  });
});

describe('short gaps', () => {
  const min = 60_000;
  it('marks plain /log calls as taps and back-dated or batched ones as backfill', async () => {
    const { call, mem, clock } = setup();
    await call('POST', '/log', {});
    await call('POST', '/log', { chewed_at: new Date(clock.now - 3 * 60 * min).toISOString() });
    await call('POST', '/log', { count: 3 });
    await call('POST', '/log', { chewed_at: new Date(clock.now - 30_000).toISOString() });
    expect(mem.rows.map((r) => r.source)).toEqual(['tap', 'backfill', 'backfill', 'backfill', 'backfill', 'tap']);
    expect(logSource(clock.now, 1, clock.now)).toBe('tap');
    expect(logSource(clock.now - 3 * min, 1, clock.now)).toBe('backfill');
    expect(logSource(clock.now, 2, clock.now)).toBe('backfill');
  });

  it('/summary and /widget report N, short gaps today, the shortest gap, the 14-day series and the countdown mark', async () => {
    const { call, mem, clock } = setup();
    mem.setQuick(20);
    const at = (m: number) => new Date(clock.now - m * min).toISOString();
    // Taps 50, 35 and 10 minutes ago (gaps 15 and 25 min) and a backfill batch at 2-3 min ago.
    mem.rows.push(
      { id: 'a', user_id: OWNER, chewed_at: at(50), note: null, created_at: 0, source: 'tap' },
      { id: 'b', user_id: OWNER, chewed_at: at(35), note: null, created_at: 0, source: 'tap' },
      { id: 'c', user_id: OWNER, chewed_at: at(10), note: null, created_at: 0, source: 'tap' },
    );
    for (const path of ['/summary', '/widget']) {
      const r = await call('GET', path);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ quick_repeat_minutes: 20, short_gaps_today: 1, shortest_gap_today_ms: 15 * min });
      expect(r.body.quick_repeat_until).toBe(new Date(clock.now + 10 * min).toISOString());
      expect(r.body.short_gaps_14d).toHaveLength(14);
      expect(r.body.short_gaps_14d[13]).toEqual({ date: '2026-12-10', count: 1 });
    }
    // A backfill piece after the last tap: its gaps are ignored and the countdown stops.
    mem.rows.push({ id: 'd', user_id: OWNER, chewed_at: at(5), note: null, created_at: 0, source: 'backfill' });
    const r = await call('GET', '/summary');
    expect(r.body.short_gaps_today).toBe(1);
    expect(r.body.quick_repeat_until).toBeNull();
  });

  it('defaults N to 30 with no settings row', async () => {
    const { call } = setup();
    const r = await call('GET', '/summary');
    expect(r.body).toMatchObject({ quick_repeat_minutes: 30, short_gaps_today: 0, shortest_gap_today_ms: null, quick_repeat_until: null });
  });
});

describe('flavours', () => {
  it('logs a valid flavour in any case, saves the listed spelling and names it in the message', async () => {
    const { call, mem } = setup();
    const r = await call('POST', '/log', { flavor: 'wINTERmint' });
    expect(r.status).toBe(201);
    expect(mem.rows.map((x) => x.flavor)).toEqual(['Wintermint']);
    expect(r.body.logged[0].flavor).toBe('Wintermint');
    expect(r.body.message).toBe('Logged Wintermint. 1 today (7 left).');
    expect(r.body.today_by_flavor).toEqual([
      { flavor: 'Peppermint', count: 0 },
      { flavor: 'Wintermint', count: 1 },
    ]);
  });

  it('a tap with a flavour becomes the current flavour; back-dated pieces leave it alone', async () => {
    const { call, mem, clock } = setup();
    await call('POST', '/log', { flavor: 'Wintermint' });
    expect(mem.flavorWrites).toEqual(['Wintermint']);
    const plain = await call('POST', '/log', {});
    expect(plain.body.message).toBe('Logged Wintermint. 2 today (6 left).');
    expect(plain.body.last_flavor).toBe('Wintermint');
    // Same flavour again: nothing to write.
    await call('POST', '/log', { flavor: 'wintermint' });
    expect(mem.flavorWrites).toEqual(['Wintermint']);
    // Back-dated and batched pieces don't change the current flavour.
    await call('POST', '/log', { flavor: 'Peppermint', chewed_at: new Date(clock.now - 3 * 3600_000).toISOString() });
    await call('POST', '/log', { flavor: 'Peppermint', count: 2 });
    expect(mem.flavorWrites).toEqual(['Wintermint']);
    expect((await call('GET', '/summary')).body.last_flavor).toBe('Wintermint');
  });

  it('with no flavour, uses last_flavor, or the first flavour when none was picked yet', async () => {
    const fresh = setup();
    const a = await fresh.call('POST', '/log', {});
    expect(a.body.message).toBe('Logged Peppermint. 1 today (7 left).');
    expect(fresh.mem.rows[0].flavor).toBe('Peppermint');
    expect(fresh.mem.flavorWrites).toEqual([]);

    const picked = setup();
    picked.mem.setFlavors(['Peppermint', 'Wintermint'], 'Wintermint');
    for (const body of [undefined, '', {}, { flavor: null }, { flavor: '  ' }]) {
      const r = await picked.call('POST', '/log', body);
      expect(r.status).toBe(201);
    }
    expect(picked.mem.rows.map((x) => x.flavor)).toEqual(Array(5).fill('Wintermint'));
    expect(picked.mem.flavorWrites).toEqual([]);
  });

  it('refuses a flavour that is not in the list with a clear 400, and saves nothing', async () => {
    const { call, mem } = setup();
    const r = await call('POST', '/log', { flavor: 'Spearmint' });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({
      error: 'invalid_flavor',
      message: 'Unknown flavour "Spearmint". Use one of: Peppermint, Wintermint.',
      field: 'flavor',
      flavors: ['Peppermint', 'Wintermint'],
    });
    const notText = await call('POST', '/log', { flavor: 7 });
    expect(notText.status).toBe(400);
    expect(notText.body.error).toBe('invalid_flavor');
    expect(mem.rows).toHaveLength(0);
    expect(mem.flavorWrites).toEqual([]);
  });

  it('accepts flavours added to the list later', async () => {
    const { call, mem } = setup();
    mem.setFlavors(['Peppermint', 'Wintermint', 'Spearmint']);
    const r = await call('POST', '/log', { flavor: 'spearmint' });
    expect(r.status).toBe(201);
    expect(r.body.message).toBe('Logged Spearmint. 1 today (7 left).');
    expect(r.body.flavors).toEqual(['Peppermint', 'Wintermint', 'Spearmint']);
  });

  it('still answers 201 if remembering the flavour fails, so the Shortcut does not log twice', async () => {
    const { call, mem } = setup();
    mem.rate.lastFlavorThrows = true;
    const r = await call('POST', '/log', { flavor: 'Wintermint' });
    expect(r.status).toBe(201);
    expect(mem.rows).toHaveLength(1);
    expect(r.body.last_flavor).toBe('Peppermint');
  });

  it('/summary and /widget report the list, last_flavor, today and the last 14 days by flavour', async () => {
    const { call, mem, clock } = setup();
    mem.setFlavors(['Peppermint', 'Wintermint'], 'Wintermint');
    const H = 3600_000;
    mem.rows.push(
      { id: 'a', user_id: OWNER, chewed_at: new Date(clock.now - 2 * H).toISOString(), note: null, created_at: 0, source: 'tap', flavor: 'Peppermint' },
      { id: 'b', user_id: OWNER, chewed_at: new Date(clock.now - 1 * H).toISOString(), note: null, created_at: 0, source: 'tap', flavor: 'Wintermint' },
      { id: 'c', user_id: OWNER, chewed_at: new Date(clock.now - 0.5 * H).toISOString(), note: null, created_at: 0, source: 'tap', flavor: 'Wintermint' },
      { id: 'd', user_id: OWNER, chewed_at: new Date(clock.now - 30 * H).toISOString(), note: null, created_at: 0, source: 'tap', flavor: null },
    );
    for (const path of ['/summary', '/widget']) {
      const r = await call('GET', path);
      expect(r.status).toBe(200);
      expect(r.body.flavors).toEqual(['Peppermint', 'Wintermint']);
      expect(r.body.last_flavor).toBe('Wintermint');
      expect(r.body.today_by_flavor).toEqual([
        { flavor: 'Peppermint', count: 1 },
        { flavor: 'Wintermint', count: 2 },
      ]);
      expect(r.body.flavors_14d).toHaveLength(14);
      expect(r.body.flavors_14d[13]).toEqual({
        date: '2026-12-10',
        count: 3,
        by_flavor: [
          { flavor: 'Peppermint', count: 1 },
          { flavor: 'Wintermint', count: 2 },
          { flavor: null, count: 0 },
        ],
      });
      expect(r.body.flavors_14d[12].by_flavor.find((c: { flavor: string | null }) => c.flavor === null).count).toBe(1);
      // Time until the next piece goes to the earlier piece's flavour: P -> 1h, W -> 30m.
      expect(r.body.flavor_stats).toEqual([
        { flavor: 'Peppermint', avg_7d: 0, next_gap_today_ms: H, next_gaps_today: 1, next_gap_14d_ms: H, next_gaps_14d: 1 },
        { flavor: 'Wintermint', avg_7d: 0, next_gap_today_ms: 0.5 * H, next_gaps_today: 1, next_gap_14d_ms: 0.5 * H, next_gaps_14d: 1 },
        { flavor: null, avg_7d: 1, next_gap_today_ms: null, next_gaps_today: 0, next_gap_14d_ms: null, next_gaps_14d: 0 },
      ]);
    }
    const w = await call('GET', '/widget');
    expect(w.body.recent.map((p: { flavor: string | null }) => p.flavor)).toEqual(['Wintermint', 'Wintermint', 'Peppermint', null]);
  });
});

describe('POST /undo', () => {
  it('removes the most recently logged piece, even if back-dated', async () => {
    const { call, clock } = setup();
    await call('POST', '/log', {});
    clock.now += 60_000;
    await call('POST', '/log', { chewed_at: '2026-12-10T08:00:00-05:00' });
    const r = await call('POST', '/undo');
    expect(r.status).toBe(200);
    expect(r.body.undone.chewed_at).toBe('2026-12-10T13:00:00Z'.replace('Z', '.000Z'));
    expect(r.body.today_count).toBe(1);
    expect(r.body.message).toBe('Removed the 8:00 AM Peppermint piece. 1 today (7 left).');
  });

  it('only looks back 10 minutes', async () => {
    const { call, clock } = setup();
    await call('POST', '/log', {});
    clock.now += 10 * 60_000 + 1000;
    const r = await call('POST', '/undo');
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ error: 'nothing_to_undo', today_count: 1 });
  });
});

describe('routing, CORS and rate limiting', () => {
  it('parses routes from any path prefix', () => {
    expect(routeOf('/functions/v1/gum/log')).toBe('log');
    expect(routeOf('/gum/summary/')).toBe('summary');
    expect(routeOf('/undo')).toBe('undo');
    expect(routeOf('/gum')).toBe('');
  });

  it('returns 404 / 405 JSON for unknown routes and wrong methods', async () => {
    const { call } = setup();
    expect((await call('GET', '/nope')).status).toBe(404);
    const r = await call('GET', '/log');
    expect(r.status).toBe(405);
    expect(r.res.headers.get('allow')).toBe('POST, OPTIONS');
  });

  it('answers preflight only for the dashboard origin', async () => {
    const { handle } = setup();
    const ok = await handle(new Request(BASE + '/log', { method: 'OPTIONS', headers: { origin: ORIGIN } }));
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(ok.headers.get('access-control-allow-headers')).toContain('authorization');
    const bad = await handle(new Request(BASE + '/log', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('adds CORS headers for the dashboard and none for phone clients', async () => {
    const { call } = setup();
    const browser = await call('GET', '/summary', undefined, { origin: ORIGIN });
    expect(browser.res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const phone = await call('GET', '/summary');
    expect(phone.status).toBe(200);
    expect(phone.res.headers.get('access-control-allow-origin')).toBeNull();
    const other = await call('GET', '/summary', undefined, { origin: 'https://evil.example' });
    expect(other.status).toBe(403);
  });

  it('returns 429 with Retry-After when over the limit, and fails open if the limiter is down', async () => {
    const { call, mem } = setup();
    mem.rate.allowed = false;
    const r = await call('GET', '/summary');
    expect(r.status).toBe(429);
    expect(r.res.headers.get('retry-after')).toBe('17');
    expect(r.body.error).toBe('rate_limited');
    mem.rate.allowed = true;
    mem.rate.throws = true;
    expect((await call('GET', '/summary')).status).toBe(200);
  });

  it('does not touch the rate limiter for unauthenticated requests', async () => {
    const { call, mem } = setup();
    await call('GET', '/summary', undefined, { authorization: 'Bearer wrong' });
    expect(mem.rate.calls).toBe(0);
  });
});
