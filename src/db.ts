// IndexedDB 持久层：materials / patterns / plans / logs / kv 五个 store
import type { Material, Pattern, Plan, StockLog, Settings } from './types';
import { DEFAULT_SETTINGS } from './types';

const DB_NAME = 'luodian-mop-system';
const DB_VERSION = 1;

export const STORE = {
  materials: 'materials',
  patterns: 'patterns',
  plans: 'plans',
  logs: 'logs',
  kv: 'kv',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.materials)) db.createObjectStore(STORE.materials, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.patterns)) db.createObjectStore(STORE.patterns, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.plans)) db.createObjectStore(STORE.plans, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.logs)) db.createObjectStore(STORE.logs, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.kv)) db.createObjectStore(STORE.kv, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = run(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export function dbGetAll<T>(store: string): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export function dbGet<T>(store: string, key: string): Promise<T | undefined> {
  return tx<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

export function dbPut<T>(store: string, value: T): Promise<IDBValidKey> {
  return tx(store, 'readwrite', (s) => s.put(value as unknown as object));
}

export async function dbPutMany<T>(store: string, values: T[]): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(store, 'readwrite');
    const s = t.objectStore(store);
    for (const v of values) s.put(v as unknown as object);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export function dbDelete(store: string, key: string): Promise<void> {
  return tx(store, 'readwrite', (s) => s.delete(key) as IDBRequest<undefined>).then(() => undefined);
}

export async function dbClear(store: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(store, 'readwrite');
    t.objectStore(store).clear();
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

// ---------- KV（设置 / 播种标记） ----------

interface KvRow<T> {
  key: string;
  value: T;
}

export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const row = await dbGet<KvRow<T>>(STORE.kv, key);
  return row ? row.value : fallback;
}

export function kvSet<T>(key: string, value: T): Promise<IDBValidKey> {
  return dbPut(STORE.kv, { key, value } satisfies KvRow<T>);
}

export async function loadSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await kvGet<Partial<Settings>>('settings', {})) };
}

// 类型便捷重导出
export type { Material, Pattern, Plan, StockLog, Settings };
