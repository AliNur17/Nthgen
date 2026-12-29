// The browser's small stores, made safe: a browser may block them or run out of room, and that must not stop the app.
class SafeStorage {
  private memory = new Map<string, string>(); // what the browser refused; lasts until the page closes
  constructor(private real: () => Storage) {}
  get(k: string): string | null { const m = this.memory.get(k); if (m !== undefined) return m; try { return this.real().getItem(k); } catch { return null; } }
  /** For settings: a refused value still counts until the page closes. */
  set(k: string, v: string) { if (this.put(k, v)) this.memory.delete(k); else this.memory.set(k, v); }
  /** For work: false when the browser did not store it. */
  put(k: string, v: string): boolean { try { this.real().setItem(k, v); return true; } catch { return false; } }
  remove(k: string) { this.memory.delete(k); try { this.real().removeItem(k); } catch { /* blocked: nothing was stored */ } }
  keys(): string[] { try { const s = this.real(); return Array.from({ length: s.length }, (_, i) => s.key(i)!); } catch { return []; } }
}
export const local = new SafeStorage(() => localStorage);
export const session = new SafeStorage(() => sessionStorage);
