/** Each caller can stop waiting independently. Cancel the probe when its last waiter leaves. */
export class SharedMemberCheck<T> {
  private readonly checks = new Map<string, { controller: AbortController; promise: Promise<T>; waiters: number }>();

  run(key: string, signal: AbortSignal, check: (signal: AbortSignal) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    let entry = this.checks.get(key);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, waiters: 0, promise: Promise.resolve().then(() => check(controller.signal)) };
      this.checks.set(key, entry);
    }
    const shared = entry;
    shared.waiters++;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const release = () => {
        if (settled) return false;
        settled = true;
        signal.removeEventListener('abort', abort);
        if (--shared.waiters === 0) {
          if (this.checks.get(key) === shared) this.checks.delete(key);
          shared.controller.abort();
        }
        return true;
      };
      const abort = () => { if (release()) reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      shared.promise.then(value => { if (release()) resolve(value); }, error => { if (release()) reject(error); });
    });
  }
}
