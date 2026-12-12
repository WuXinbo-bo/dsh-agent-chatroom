/** Bound stream-driven reads and retain a trailing update while a request is in flight. */
export function coalescedWorkflowRefresh(refresh: () => Promise<unknown>, delayMs = 250) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingAt: number | undefined;
  let deadline = 0;
  let startedAt = -Infinity;
  let running = false;
  let disposed = false;
  const arm = () => {
    if (disposed || running || pendingAt === undefined) return;
    if (timer && deadline <= pendingAt) return;
    clearTimeout(timer);
    deadline = pendingAt;
    timer = setTimeout(() => {
      timer = undefined;
      pendingAt = undefined;
      running = true;
      startedAt = Date.now();
      void refresh().catch(() => undefined).finally(() => {
        running = false;
        // Time spent reading is already part of the notification's wait.
        // A slow request must not restart a fresh coalescing window.
        arm();
      });
    }, Math.max(0, deadline - Date.now()));
  };
  const scheduleAt = (requestedAt: number) => {
    if (disposed) return;
    pendingAt = Math.min(pendingAt ?? requestedAt, requestedAt);
    arm();
  };
  return {
    schedule: () => scheduleAt(Date.now() + delayMs),
    // The runtime already batches prose. Read its first notification immediately,
    // then bound subsequent reads by start time instead of adding a second wait
    // to every batch. Slow reads retain one trailing notification, never overlap.
    scheduleSoon: () => scheduleAt(Math.max(Date.now(), startedAt + Math.min(delayMs, 80))),
    dispose() { disposed = true; pendingAt = undefined; clearTimeout(timer); }
  };
}
