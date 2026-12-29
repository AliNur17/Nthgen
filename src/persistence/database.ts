// One of the browser's databases. Each write is confirmed, and one that never answers must not block saving for good.
const OPEN_MS = 4000, WRITE_MS = 8000;

export class Database {
  private conn: IDBDatabase | null = null; private opening: Promise<IDBDatabase | null> | null = null;
  constructor(private name: string, private stores: string[]) {}
  /** The database answered: a failure is then about the data, not about a browser without one. */
  get open() { return !!this.conn; }
  private connect(): Promise<IDBDatabase | null> {
    if (this.conn) return Promise.resolve(this.conn);
    return (this.opening ??= new Promise(res => {
      const late = setTimeout(() => res(null), OPEN_MS); // if it opens after all, `conn` is used from then on
      const lost = () => { this.conn = this.opening = null; };
      try {
        const r = indexedDB.open(this.name, 1);
        r.onupgradeneeded = () => { for (const s of this.stores) r.result.createObjectStore(s); };
        r.onsuccess = () => { clearTimeout(late); const c = this.conn = r.result; c.onclose = lost; c.onversionchange = () => { c.close(); lost(); }; res(c); };
        r.onerror = () => { clearTimeout(late); res(null); };
      } catch { clearTimeout(late); res(null); }
    }));
  }
  /** Resolves when the transaction has really completed, not when a request in it succeeded. */
  async tx<T = void>(mode: IDBTransactionMode, fn: (store: (name: string) => IDBObjectStore, result: (v: T) => void) => void): Promise<T> {
    const d = await this.connect();
    if (!d) throw new Error('the browser’s database is not available');
    return new Promise<T>((res, rej) => {
      const t = d.transaction(this.stores, mode); let out: T;
      const late = setTimeout(() => { rej(new Error('the browser’s database did not answer')); try { t.abort(); } catch { /* already over */ } }, WRITE_MS);
      t.oncomplete = () => { clearTimeout(late); res(out); };
      t.onabort = () => { clearTimeout(late); rej(t.error ?? new Error('the browser refused the write')); };
      fn(n => t.objectStore(n), v => { out = v; });
    });
  }
}
