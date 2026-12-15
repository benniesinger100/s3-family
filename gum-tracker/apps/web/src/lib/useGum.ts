// Data layer for the dashboard.
//
// Writes of NEW pieces always go through an IndexedDB outbox first, then sync:
// that makes "New piece" instant, works offline, and can't double-insert
// because each piece carries a client-generated id (upsert, ignore duplicates).
// Reads come straight from Postgres via supabase-js (RLS keeps them to you),
// refreshed by Realtime when the Shortcut logs a piece.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  DAY_MS,
  DEFAULT_DAILY_LIMIT,
  DEFAULT_QUICK_REPEAT_MINUTES,
  addDays,
  clampLimit,
  clampQuickRepeat,
  currentFlavor,
  dateKey,
  normaliseFlavors,
  startOfDay,
  type PieceSource,
} from '@gum/stats';
import { DB_SCHEMA, supabase } from './supabase';
import { kv, outbox } from './idb';
import { errorMessage } from './time';
import type { OutboxItem, Piece } from './types';

const PAGE = 1000;
const INITIAL_DAYS = 45; // 30-day heat strip + 14-day chart + 15 days for the averages
const OLDER_STEP_DAYS = 60;

type PgError = { code?: string; message?: string } | null;

interface Snapshot {
  server: Piece[];
  since: number;
  firstChewedAt: string | null;
  lastChewedAt: string | null;
  limit: number;
  /** Missing in snapshots saved before short gaps existed. */
  quickRepeat?: number;
  /** Missing in snapshots saved before flavours existed. */
  flavors?: string[];
  lastFlavor?: string | null;
  savedAt: number;
}

export type RealtimeState = 'connecting' | 'live' | 'off';

/** Network-ish failures are retried later; anything with a Postgres/PostgREST code is permanent. */
function isTransient(error: PgError, status?: number): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!error) return false;
  if (status === 0 || status === 429 || (status !== undefined && status >= 500)) return true;
  return !error.code;
}

function asError(e: PgError | unknown): Error {
  return e instanceof Error ? e : new Error(errorMessage(e));
}

async function fetchPieces(uid: string, sinceIso: string | null): Promise<Piece[]> {
  const out: Piece[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from('pieces').select('id, chewed_at, note, source, flavor, created_at').eq('user_id', uid);
    if (sinceIso) q = q.gte('chewed_at', sinceIso);
    const { data, error } = await q
      .order('chewed_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw asError(error);
    out.push(...(data as Piece[]));
    if (data.length < PAGE) return out;
  }
}

async function edgePiece(uid: string, ascending: boolean): Promise<string | null> {
  const { data, error } = await supabase
    .from('pieces')
    .select('chewed_at')
    .eq('user_id', uid)
    .order('chewed_at', { ascending })
    .limit(1)
    .maybeSingle();
  if (error) throw asError(error);
  return (data?.chewed_at as string | undefined) ?? null;
}

export function useGum(session: Session, notify: (message: string) => void) {
  const uid = session.user.id;
  const [server, setServer] = useState<Piece[]>([]);
  const [queued, setQueued] = useState<OutboxItem[]>([]);
  const [firstChewedAt, setFirstChewedAt] = useState<string | null>(null);
  const [lastChewedAt, setLastChewedAt] = useState<string | null>(null);
  const [limit, setLimitState] = useState(DEFAULT_DAILY_LIMIT);
  const [quickRepeat, setQuickRepeatState] = useState(DEFAULT_QUICK_REPEAT_MINUTES);
  const [flavors, setFlavors] = useState<string[]>(() => normaliseFlavors(null));
  const [lastFlavor, setLastFlavorState] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [realtime, setRealtime] = useState<RealtimeState>('connecting');
  const [since, setSince] = useState(() => startOfDay(addDays(dateKey(Date.now()), -(INITIAL_DAYS - 1))));

  const sinceRef = useRef(since);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const requestSeq = useRef(0);
  const flushing = useRef<Promise<void> | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const limitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const limitPending = useRef(false);
  const quickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const quickPending = useRef(false);
  /** A flavour picked on this device that the server hasn't stored yet (kept across reloads). */
  const flavorPending = useRef<string | null>(null);

  const reloadQueue = useCallback(async () => {
    const all = await outbox.all();
    setQueued(all.filter((i) => i.user_id === uid));
  }, [uid]);

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    const sinceMs = sinceRef.current;
    try {
      const [pieces, first, last, settings] = await Promise.all([
        fetchPieces(uid, new Date(sinceMs).toISOString()),
        edgePiece(uid, true),
        edgePiece(uid, false),
        supabase.from('settings').select('daily_limit, quick_repeat_minutes, flavors, last_flavor').eq('user_id', uid).maybeSingle(),
      ]);
      if (settings.error) throw asError(settings.error);
      if (seq !== requestSeq.current) return; // a newer refresh is in flight
      const lim = clampLimit(settings.data?.daily_limit ?? DEFAULT_DAILY_LIMIT);
      const quick = clampQuickRepeat(settings.data?.quick_repeat_minutes ?? DEFAULT_QUICK_REPEAT_MINUTES);
      const list = normaliseFlavors(settings.data?.flavors);
      const lastF = flavorPending.current ?? ((settings.data?.last_flavor as string | null | undefined) ?? null);
      setServer(pieces);
      setFirstChewedAt(first);
      setLastChewedAt(last);
      if (!limitPending.current) setLimitState(lim);
      if (!quickPending.current) setQuickRepeatState(quick);
      setFlavors(list);
      setLastFlavorState(lastF);
      setStatus('ready');
      setLoadError(null);
      const snap: Snapshot = {
        server: pieces,
        since: sinceMs,
        firstChewedAt: first,
        lastChewedAt: last,
        limit: lim,
        quickRepeat: quick,
        flavors: list,
        lastFlavor: lastF,
        savedAt: Date.now(),
      };
      void kv.set(`snapshot:${uid}`, snap);
    } catch (e) {
      if (seq !== requestSeq.current) return;
      setStatus('ready');
      setLoadError(navigator.onLine ? errorMessage(e) : null);
    }
  }, [uid]);

  const scheduleRefresh = useCallback(
    (delay = 300) => {
      clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => void refresh(), delay);
    },
    [refresh],
  );

  /** Send everything in the outbox. Safe to call any time; concurrent calls share one run. */
  const flush = useCallback((): Promise<void> => {
    if (flushing.current) return flushing.current;
    const run = (async () => {
      const items = (await outbox.all()).filter((i) => i.user_id === uid);
      if (!items.length || !navigator.onLine) return;
      const rows = items.map(({ id, user_id, chewed_at, note, source, flavor }) => ({ id, user_id, chewed_at, note, source: source ?? 'tap', flavor: flavor ?? null }));
      const { error, status: httpStatus } = await supabase
        .from('pieces')
        .upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
      if (!error) {
        await outbox.deleteMany(items.map((i) => i.id));
      } else if (isTransient(error, httpStatus)) {
        return; // keep them; retried on reconnect / every 30s
      } else {
        // Isolate the bad row(s) so one invalid piece can't block the rest forever.
        for (const it of items) {
          const r = await supabase.from('pieces').upsert([rows.find((x) => x.id === it.id)!], { onConflict: 'id', ignoreDuplicates: true });
          if (!r.error) await outbox.deleteMany([it.id]);
          else if (!isTransient(r.error, r.status)) {
            await outbox.deleteMany([it.id]);
            notifyRef.current(`Couldn't save a piece: ${r.error.message}`);
          }
        }
      }
      await reloadQueue();
      scheduleRefresh(50);
    })().finally(() => {
      flushing.current = null;
    });
    flushing.current = run;
    return run;
  }, [uid, reloadQueue, scheduleRefresh]);

  /** Store the flavour picked on this device as gum.settings.last_flavor; retried when back online. */
  const saveFlavor = useCallback(async () => {
    const value = flavorPending.current;
    if (!value || !navigator.onLine) return;
    const { error, status: httpStatus } = await supabase.from('settings').upsert({ user_id: uid, last_flavor: value });
    if (flavorPending.current !== value) return; // picked again meanwhile; that save follows
    if (!error) {
      flavorPending.current = null;
      void kv.set(`flavor-pending:${uid}`, null);
    } else if (!isTransient(error, httpStatus)) {
      flavorPending.current = null;
      void kv.set(`flavor-pending:${uid}`, null);
      notifyRef.current(`Couldn't save your flavour: ${error.message}`);
      scheduleRefresh(0);
    }
  }, [uid, scheduleRefresh]);

  // Startup: show the cached snapshot + queued pieces immediately, then go to the network.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const snap = await kv.get<Snapshot>(`snapshot:${uid}`);
      if (snap && !cancelled && requestSeq.current === 0) {
        sinceRef.current = Math.min(sinceRef.current, snap.since);
        setSince(sinceRef.current);
        setServer(snap.server);
        setFirstChewedAt(snap.firstChewedAt);
        setLastChewedAt(snap.lastChewedAt);
        setLimitState(snap.limit);
        setQuickRepeatState(clampQuickRepeat(snap.quickRepeat ?? DEFAULT_QUICK_REPEAT_MINUTES));
        setFlavors(normaliseFlavors(snap.flavors));
        setLastFlavorState(snap.lastFlavor ?? null);
        setStatus('ready');
      }
      const pendingFlavor = await kv.get<string | null>(`flavor-pending:${uid}`);
      if (pendingFlavor && !cancelled && !flavorPending.current) {
        flavorPending.current = pendingFlavor;
        setLastFlavorState(pendingFlavor);
      }
      await reloadQueue();
      if (cancelled) return;
      await flush();
      await saveFlavor();
      await refresh();
    })();
    return () => {
      cancelled = true;
    };
  }, [uid, flush, refresh, reloadQueue, saveFlavor]);

  // Realtime + reconnect / foreground handling.
  useEffect(() => {
    const channel = supabase
      .channel(`gum-pieces-${uid}`)
      .on('postgres_changes', { event: '*', schema: DB_SCHEMA, table: 'pieces', filter: `user_id=eq.${uid}` }, () =>
        scheduleRefresh(),
      )
      .subscribe((state) => {
        setRealtime(state === 'SUBSCRIBED' ? 'live' : state === 'CLOSED' || state === 'CHANNEL_ERROR' ? 'off' : 'connecting');
      });
    const onOnline = () => {
      setOnline(true);
      void flush();
      void saveFlavor();
      scheduleRefresh(0);
    };
    const onOffline = () => setOnline(false);
    // iOS suspends sockets in the background: catch up whenever the app comes back.
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void flush();
        void saveFlavor();
        scheduleRefresh(0);
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    const retry = setInterval(() => {
      void flush();
      void saveFlavor();
    }, 30_000);
    return () => {
      void supabase.removeChannel(channel);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(retry);
      clearTimeout(refreshTimer.current);
    };
  }, [uid, flush, saveFlavor, scheduleRefresh]);

  const pieces = useMemo<Piece[]>(() => {
    const ids = new Set(server.map((p) => p.id));
    const pending = queued
      .filter((q) => !ids.has(q.id))
      .map((q) => ({ id: q.id, chewed_at: q.chewed_at, note: q.note, source: q.source ?? 'tap', flavor: q.flavor ?? null, pending: true }));
    return [...pending, ...server].sort((a, b) => Date.parse(b.chewed_at) - Date.parse(a.chewed_at));
  }, [server, queued]);

  /** Earliest/latest piece we know of, including ones waiting to sync. */
  const bounds = useMemo(() => {
    let first = firstChewedAt ? Date.parse(firstChewedAt) : Infinity;
    let last = lastChewedAt ? Date.parse(lastChewedAt) : -Infinity;
    for (const p of pieces) {
      const ms = Date.parse(p.chewed_at);
      if (ms < first) first = ms;
      if (ms > last) last = ms;
    }
    return { first: Number.isFinite(first) ? first : null, last: Number.isFinite(last) ? last : null };
  }, [pieces, firstChewedAt, lastChewedAt]);

  // ---------------------------------------------------------------- actions

  /** The flavour the switch shows: the one picked last, else the first in the list. */
  const flavor = currentFlavor(lastFlavor, flavors);

  const logPieces = useCallback(
    async (times: number[], note: string | null, source: PieceSource, pieceFlavor: string | null): Promise<string[]> => {
      const now = new Date().toISOString();
      const items: OutboxItem[] = times.map((ms) => ({
        id: crypto.randomUUID(),
        user_id: uid,
        chewed_at: new Date(ms).toISOString(),
        note,
        source,
        flavor: pieceFlavor,
        queued_at: now,
      }));
      await outbox.putMany(items);
      setQueued((q) => [...q, ...items]);
      void flush();
      return items.map((i) => i.id);
    },
    [uid, flush],
  );

  const isQueued = async (id: string) => {
    await flushing.current; // let an in-flight send finish so we know where the piece lives
    return (await outbox.all()).find((i) => i.id === id && i.user_id === uid);
  };

  const deletePieces = useCallback(
    async (ids: string[]) => {
      const remote: string[] = [];
      for (const id of ids) {
        if (await isQueued(id)) await outbox.deleteMany([id]);
        else remote.push(id);
      }
      await reloadQueue();
      if (remote.length) {
        setServer((s) => s.filter((p) => !remote.includes(p.id)));
        const { error } = await supabase.from('pieces').delete().eq('user_id', uid).in('id', remote);
        if (error) {
          scheduleRefresh(0);
          throw new Error(navigator.onLine ? error.message : "You're offline. Deleting needs a connection.");
        }
      }
      scheduleRefresh();
    },
    [uid, reloadQueue, scheduleRefresh],
  );

  const updatePiece = useCallback(
    async (id: string, patch: { chewed_at: string; note: string | null; flavor: string | null }) => {
      const q = await isQueued(id);
      if (q) {
        await outbox.putMany([{ ...q, ...patch }]);
        await reloadQueue();
        void flush();
        return;
      }
      const { error } = await supabase.from('pieces').update(patch).eq('user_id', uid).eq('id', id);
      if (error) throw new Error(navigator.onLine ? error.message : "You're offline. Editing needs a connection.");
      setServer((s) => s.map((p) => (p.id === id ? { ...p, ...patch } : p)));
      scheduleRefresh();
    },
    [uid, reloadQueue, flush, scheduleRefresh],
  );

  const setLimit = useCallback(
    (next: number) => {
      const value = clampLimit(next);
      setLimitState(value);
      limitPending.current = true;
      clearTimeout(limitTimer.current);
      limitTimer.current = setTimeout(async () => {
        const { error } = await supabase.from('settings').upsert({ user_id: uid, daily_limit: value });
        limitPending.current = false;
        if (error) {
          notifyRef.current(navigator.onLine ? `Couldn't save your limit: ${error.message}` : "You're offline. Your limit wasn't saved.");
          scheduleRefresh(0);
        }
      }, 450);
    },
    [uid, scheduleRefresh],
  );

  const setQuickRepeat = useCallback(
    (next: number) => {
      const value = clampQuickRepeat(next);
      setQuickRepeatState(value);
      quickPending.current = true;
      clearTimeout(quickTimer.current);
      quickTimer.current = setTimeout(async () => {
        const { error } = await supabase.from('settings').upsert({ user_id: uid, quick_repeat_minutes: value });
        quickPending.current = false;
        if (error) {
          notifyRef.current(navigator.onLine ? `Couldn't save your short-gap time: ${error.message}` : "You're offline. Your short-gap time wasn't saved.");
          scheduleRefresh(0);
        }
      }, 450);
    },
    [uid, scheduleRefresh],
  );

  /** The switch: remembered here at once, and as gum.settings.last_flavor for other devices. */
  const setFlavor = useCallback(
    (next: string) => {
      setLastFlavorState(next);
      flavorPending.current = next;
      void kv.set(`flavor-pending:${uid}`, next);
      void saveFlavor();
    },
    [uid, saveFlavor],
  );

  const loadOlder = useCallback(async () => {
    sinceRef.current = sinceRef.current - OLDER_STEP_DAYS * DAY_MS;
    setSince(sinceRef.current);
    await refresh();
  }, [refresh]);

  const fetchAll = useCallback(() => fetchPieces(uid, null), [uid]);

  const importRows = useCallback(
    async (rows: { chewed_at: string; note: string | null; flavor: string | null }[], onProgress?: (done: number) => void) => {
      let done = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const batch = rows
          .slice(i, i + 500)
          .map((r) => ({ user_id: uid, chewed_at: r.chewed_at, note: r.note, flavor: r.flavor, source: 'import' as const }));
        const { error } = await supabase.from('pieces').insert(batch);
        if (error) throw new Error(`Imported ${done} of ${rows.length}, then failed: ${error.message}`);
        done += batch.length;
        onProgress?.(done);
      }
      scheduleRefresh(0);
      return done;
    },
    [uid, scheduleRefresh],
  );

  return {
    pieces,
    queuedCount: queued.length,
    limit,
    quickRepeat,
    flavors,
    flavor,
    status,
    loadError,
    online,
    realtime,
    since,
    firstMs: bounds.first,
    lastMs: bounds.last,
    actions: { logPieces, deletePieces, updatePiece, setLimit, setQuickRepeat, setFlavor, loadOlder, fetchAll, importRows, refresh },
  };
}

export type GumData = ReturnType<typeof useGum>;
