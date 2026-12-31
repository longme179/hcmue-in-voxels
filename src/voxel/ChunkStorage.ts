const DB_NAME = 'hcmue-voxels-builds-v1';
const STORE_NAME = 'chunks';
const DB_VERSION = 1;

export interface StoredChunkRecord {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  solidCount: number;
  rle: Uint8Array;
  updatedAt: number;
}

export function encodeChunkRle(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  const n = data.length;
  while (i < n) {
    const val = data[i];
    let run = 1;
    while (i + run < n && data[i + run] === val && run < 65535) {
      run++;
    }
    out.push(run & 0xff, (run >>> 8) & 0xff, val);
    i += run;
  }
  return new Uint8Array(out);
}

export function decodeChunkRle(rle: Uint8Array, expectedLength: number): Uint8Array {
  const data = new Uint8Array(expectedLength);
  let writePos = 0;
  for (let i = 0; i + 2 < rle.length; i += 3) {
    const run = rle[i] | (rle[i + 1] << 8);
    const val = rle[i + 2];
    const end = Math.min(expectedLength, writePos + run);
    if (val !== 0) {
      data.fill(val, writePos, end);
    }
    writePos = end;
    if (writePos >= expectedLength) break;
  }
  return data;
}

export class ChunkStorage {
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  private open(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }

    this.dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  public async loadAll(): Promise<StoredChunkRecord[]> {
    const db = await this.open();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? (req.result as StoredChunkRecord[]) : [];
          resolve(rows);
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  public async saveBatch(upserts: StoredChunkRecord[], deletes: string[]): Promise<void> {
    if (upserts.length === 0 && deletes.length === 0) return;
    const db = await this.open();
    if (!db) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const rec of upserts) {
          store.put(rec);
        }
        for (const key of deletes) {
          store.delete(key);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public async clearAll(): Promise<void> {
    const db = await this.open();
    if (!db) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
