// Database access for the "gum" function via PostgREST, using plain fetch
// (no npm dependencies, so cold starts stay fast and nothing is resolved at
// boot). Runs with the project's secret/service key, which bypasses RLS, so
// every query is explicitly scoped to the user id it is given (GUM_OWNER_USER_ID).
// All tables live in the "gum" schema, selected per request with PostgREST's
// Accept-Profile (reads) / Content-Profile (writes and RPC) headers.

import type { PieceSource } from '../_shared/stats.ts';
import type { GumStore, PieceRow } from './handler.ts';

const PAGE = 1000; // PostgREST's default max_rows
export const SCHEMA = 'gum';

type Query = Record<string, string | number>;

export function createRestStore(supabaseUrl: string, secretKey: string, fetchImpl: typeof fetch = fetch): GumStore {
  const base = `${supabaseUrl.replace(/\/+$/, '')}/rest/v1`;
  const headers: Record<string, string> = { apikey: secretKey, 'Content-Type': 'application/json' };
  // Legacy service_role keys are JWTs and go in Authorization too; new sb_secret_ keys must not.
  if (secretKey.startsWith('eyJ')) headers.Authorization = `Bearer ${secretKey}`;

  async function rest<T>(method: string, path: string, query: Query = {}, body?: unknown, prefer?: string): Promise<T> {
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    const res = await fetchImpl(`${base}/${path}${qs.size ? `?${qs}` : ''}`, {
      method,
      headers: {
        ...headers,
        // PostgREST reads the schema from Accept-Profile on GET/HEAD and Content-Profile otherwise.
        ...(method === 'GET' || method === 'HEAD' ? { 'Accept-Profile': SCHEMA } : { 'Content-Profile': SCHEMA }),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text;
      try {
        detail = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        // keep raw text
      }
      throw new Error(`${method} ${path} failed (${res.status}): ${detail}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  const one = async (userId: string, order: 'asc' | 'desc') => {
    const rows = await rest<{ chewed_at: string }[]>('GET', 'pieces', {
      select: 'chewed_at',
      user_id: `eq.${userId}`,
      order: `chewed_at.${order}`,
      limit: 1,
    });
    return rows[0]?.chewed_at ?? null;
  };

  return {
    async getSettings(userId) {
      const rows = await rest<{ daily_limit: number; quick_repeat_minutes: number; flavors: string[]; last_flavor: string | null }[]>('GET', 'settings', {
        select: 'daily_limit,quick_repeat_minutes,flavors,last_flavor',
        user_id: `eq.${userId}`,
      });
      return rows[0] ?? null;
    },

    async setLastFlavor(userId, flavor) {
      // Upsert: creates the settings row (with the default list) if there is none yet.
      await rest<null>('POST', 'settings', { on_conflict: 'user_id' }, { user_id: userId, last_flavor: flavor }, 'resolution=merge-duplicates,return=minimal');
    },

    async listPiecesSince(userId, sinceIso) {
      type Row = { chewed_at: string; source: PieceSource | null; flavor: string | null };
      const out: Row[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const rows = await rest<Row[]>('GET', 'pieces', {
          select: 'chewed_at,source,flavor',
          user_id: `eq.${userId}`,
          chewed_at: `gte.${sinceIso}`,
          order: 'chewed_at.asc,id.asc',
          limit: PAGE,
          offset,
        });
        out.push(...rows);
        if (rows.length < PAGE) return out;
      }
    },

    firstChewedAt: (userId) => one(userId, 'asc'),
    lastChewedAt: (userId) => one(userId, 'desc'),

    async listRecent(userId, limit) {
      return await rest<PieceRow[]>('GET', 'pieces', {
        select: 'id,chewed_at,note,flavor',
        user_id: `eq.${userId}`,
        order: 'chewed_at.desc,id.desc',
        limit,
      });
    },

    async insertPieces(userId, rows) {
      return await rest<PieceRow[]>(
        'POST',
        'pieces',
        { select: 'id,chewed_at,note,flavor' },
        rows.map((r) => ({ ...r, user_id: userId })),
        'return=representation',
      );
    },

    async deleteLatestLoggedSince(userId, sinceIso) {
      const latest = await rest<{ id: string }[]>('GET', 'pieces', {
        select: 'id',
        user_id: `eq.${userId}`,
        created_at: `gte.${sinceIso}`,
        order: 'created_at.desc,chewed_at.desc',
        limit: 1,
      });
      if (!latest[0]) return null;
      const deleted = await rest<PieceRow[]>(
        'DELETE',
        'pieces',
        { id: `eq.${latest[0].id}`, user_id: `eq.${userId}`, select: 'id,chewed_at,note,flavor' },
        undefined,
        'return=representation',
      );
      return deleted[0] ?? null;
    },

    async rateLimitHit(bucket, limit, windowSeconds) {
      const rows = await rest<{ allowed: boolean; retry_after_seconds: number }[]>('POST', 'rpc/rate_limit_hit', {}, {
        p_bucket: bucket,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      });
      const row = rows[0];
      if (!row) throw new Error('rate limiter returned no row');
      return { allowed: row.allowed, retryAfterSeconds: row.retry_after_seconds };
    },
  };
}
