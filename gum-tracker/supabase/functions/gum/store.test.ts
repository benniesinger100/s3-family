import { describe, expect, it } from 'vitest';
import { createRestStore } from './store.ts';

type Call = { method: string; url: URL; headers: Record<string, string>; body: unknown };

function recorder(responses: unknown[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    calls.push({
      method: init.method ?? 'GET',
      url: new URL(input),
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(responses.shift() ?? []), { status: 200 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const OWNER = '00000000-0000-4000-8000-000000000001';

describe('createRestStore (schema gum)', () => {
  it('reads from gum tables with Accept-Profile: gum', async () => {
    const { calls, fetchImpl } = recorder([[{ daily_limit: 6, quick_repeat_minutes: 25 }], [{ chewed_at: '2026-12-10T12:00:00Z' }], [{ chewed_at: '2026-12-10T12:00:00Z', source: 'tap' }]]);
    const store = createRestStore('https://ref.supabase.co/', 'sb_secret_x', fetchImpl);
    expect(await store.getSettings(OWNER)).toEqual({ daily_limit: 6, quick_repeat_minutes: 25 });
    expect(await store.lastChewedAt(OWNER)).toBe('2026-12-10T12:00:00Z');
    expect(await store.listPiecesSince(OWNER, '2026-11-25T05:00:00Z')).toEqual([{ chewed_at: '2026-12-10T12:00:00Z', source: 'tap' }]);
    expect(calls.map((c) => c.url.pathname)).toEqual(['/rest/v1/settings', '/rest/v1/pieces', '/rest/v1/pieces']);
    expect(calls[0].url.searchParams.get('select')).toBe('daily_limit,quick_repeat_minutes');
    expect(calls[2].url.searchParams.get('select')).toBe('chewed_at,source');
    for (const c of calls) {
      expect(c.method).toBe('GET');
      expect(c.headers['Accept-Profile']).toBe('gum');
      expect(c.headers['Content-Profile']).toBeUndefined();
      expect(c.url.searchParams.get('user_id')).toBe(`eq.${OWNER}`);
    }
  });

  it('writes and calls the RPC with Content-Profile: gum', async () => {
    const piece = { id: 'p1', chewed_at: '2026-12-10T12:00:00Z', note: null };
    const { calls, fetchImpl } = recorder([[piece], [{ id: 'p1' }], [piece], [{ allowed: true, hits: 1, retry_after_seconds: 30 }]]);
    const store = createRestStore('https://ref.supabase.co', 'sb_secret_x', fetchImpl);
    await store.insertPieces(OWNER, [{ chewed_at: piece.chewed_at, note: null, source: 'tap' }]);
    expect(await store.deleteLatestLoggedSince(OWNER, '2026-12-10T11:50:00Z')).toEqual(piece);
    expect(await store.rateLimitHit('k', 30, 60)).toEqual({ allowed: true, retryAfterSeconds: 30 });

    const [insert, find, del, rpc] = calls;
    expect([insert.method, insert.url.pathname, insert.headers['Content-Profile']]).toEqual(['POST', '/rest/v1/pieces', 'gum']);
    expect(insert.body).toEqual([{ chewed_at: piece.chewed_at, note: null, source: 'tap', user_id: OWNER }]);
    expect([find.method, find.headers['Accept-Profile']]).toEqual(['GET', 'gum']);
    expect([del.method, del.url.pathname, del.headers['Content-Profile']]).toEqual(['DELETE', '/rest/v1/pieces', 'gum']);
    expect(del.url.searchParams.get('user_id')).toBe(`eq.${OWNER}`);
    expect([rpc.method, rpc.url.pathname, rpc.headers['Content-Profile']]).toEqual(['POST', '/rest/v1/rpc/rate_limit_hit', 'gum']);
    for (const c of calls) expect(c.url.pathname).not.toMatch(/gum_/);
  });

  it('lists the most recent pieces newest first, with notes, scoped to the owner', async () => {
    const piece = { id: 'p9', chewed_at: '2026-12-10T12:00:00Z', note: 'after lunch' };
    const { calls, fetchImpl } = recorder([[piece]]);
    const store = createRestStore('https://ref.supabase.co', 'sb_secret_x', fetchImpl);
    expect(await store.listRecent(OWNER, 5)).toEqual([piece]);
    const [c] = calls;
    expect([c.method, c.url.pathname, c.headers['Accept-Profile']]).toEqual(['GET', '/rest/v1/pieces', 'gum']);
    expect(Object.fromEntries(c.url.searchParams)).toEqual({
      select: 'id,chewed_at,note',
      user_id: `eq.${OWNER}`,
      order: 'chewed_at.desc,id.desc',
      limit: '5',
    });
  });

  it('sends new sb_secret_ keys only as apikey, legacy JWT keys also as Bearer', async () => {
    const a = recorder([[]]);
    await createRestStore('https://ref.supabase.co', 'sb_secret_x', a.fetchImpl).getSettings(OWNER);
    expect(a.calls[0].headers.apikey).toBe('sb_secret_x');
    expect(a.calls[0].headers.Authorization).toBeUndefined();
    const b = recorder([[]]);
    await createRestStore('https://ref.supabase.co', 'eyJhbGciOiJIUzI1NiJ9.x.y', b.fetchImpl).getSettings(OWNER);
    expect(b.calls[0].headers.Authorization).toBe('Bearer eyJhbGciOiJIUzI1NiJ9.x.y');
  });
});
