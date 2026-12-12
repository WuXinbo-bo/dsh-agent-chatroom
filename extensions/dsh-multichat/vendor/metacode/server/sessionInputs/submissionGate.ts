/** Serializes admission and deduplication, including awaits before a native run starts. */
export class SessionSubmissionGate {
  private pending = new Map<string, Promise<unknown>>();
  async run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key);
    const result = (async () => { await previous?.catch(() => undefined); return operation(); })();
    this.pending.set(key, result);
    try { return await result; } finally { if (this.pending.get(key) === result) this.pending.delete(key); }
  }
}
