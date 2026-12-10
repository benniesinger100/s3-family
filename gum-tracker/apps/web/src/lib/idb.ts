// Minimal IndexedDB helpers: an "outbox" of pieces waiting to sync, and a
// key/value store for the last good data snapshot (so the app opens offline).
// Falls back to memory if IndexedDB is unavailable.
import type { OutboxItem } from './types';

const DB_NAME = 'gum-tracker';
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        if (!db) return reject(new Error('IndexedDB unavailable'));
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve((req ? req.result : undefined) as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

const memOutbox = new Map<string, OutboxItem>();
const memKv = new Map<string, unknown>();

export const outbox = {
  async all(): Promise<OutboxItem[]> {
    try {
      return await run<OutboxItem[]>('outbox', 'readonly', (s) => s.getAll());
    } catch {
      return [...memOutbox.values()];
    }
  },
  async putMany(items: OutboxItem[]): Promise<void> {
    try {
      await run('outbox', 'readwrite', (s) => {
        for (const i of items) s.put(i);
      });
    } catch {
      for (const i of items) memOutbox.set(i.id, i);
    }
  },
  async deleteMany(ids: string[]): Promise<void> {
    try {
      await run('outbox', 'readwrite', (s) => {
        for (const id of ids) s.delete(id);
      });
    } catch {
      for (const id of ids) memOutbox.delete(id);
    }
  },
};

export const kv = {
  async get<T>(key: string): Promise<T | undefined> {
    try {
      return await run<T | undefined>('kv', 'readonly', (s) => s.get(key));
    } catch {
      return memKv.get(key) as T | undefined;
    }
  },
  async set(key: string, value: unknown): Promise<void> {
    try {
      await run('kv', 'readwrite', (s) => s.put(value, key));
    } catch {
      memKv.set(key, value);
    }
  },
};
