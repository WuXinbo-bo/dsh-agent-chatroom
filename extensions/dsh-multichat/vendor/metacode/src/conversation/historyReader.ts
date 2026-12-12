/** Only history GETs use this gate. Never use automatic retries for Agent execution. */
export class HistoryPageError extends Error {}
export class HistoryReader {
  private active: { key: string; controller: AbortController; promise: Promise<boolean> } | null = null;
  private disposed = false;
  private completed = '';
  activate() { this.disposed = false; }
  cancel() { this.disposed = true; this.active?.controller.abort(); this.active = null; }
  read<T>(key: string, load: (signal: AbortSignal) => Promise<T>, apply: (page: T) => boolean | void,
    changed: (busy: boolean, error: string) => void, retryDelay = 400): Promise<boolean> {
    if (this.disposed || key === this.completed) return Promise.resolve(false);
    if (this.active) return this.active.promise;
    const controller = new AbortController();
    const operation = { key, controller, promise: Promise.resolve(false) };
    this.active = operation;
    changed(true, '');
    operation.promise = (async () => {
      let failure = '';
      try {
        let page: T;
        try { page = await load(controller.signal); }
        catch (error) {
          if (controller.signal.aborted || error instanceof HistoryPageError) throw error;
          // One bounded retry for an idempotent read, cancelled on conversation change.
          await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(timer); reject(controller.signal.reason); };
            const timer = setTimeout(() => { controller.signal.removeEventListener('abort', abort); resolve(); }, retryDelay);
            controller.signal.addEventListener('abort', abort, { once: true });
          });
          page = await load(controller.signal);
        }
        if (this.disposed || controller.signal.aborted || this.active !== operation) return false;
        if (apply(page) === false) return false;
        this.completed = key;
        return true;
      } catch (error) {
        if (!this.disposed && !controller.signal.aborted) failure = error instanceof Error ? error.message : String(error);
        return false;
      } finally {
        if (this.active === operation) { this.active = null; changed(false, failure); }
      }
    })();
    return operation.promise;
  }
}
