export function trackConfirmationAbort<T extends { resolve: (confirmed: boolean) => void }>(
  signal: AbortSignal | undefined,
  pending: T,
  queue: T[],
  respond: (confirmed: boolean) => void,
): void {
  if (signal === undefined) return;
  const resolve = pending.resolve;
  const cancel = () => {
    const index = queue.indexOf(pending);
    if (index >= 0) {
      queue.splice(index, 1);
      if (index === 0) respond(false);
      pending.resolve(false);
    }
  };
  pending.resolve = (confirmed) => {
    signal.removeEventListener("abort", cancel);
    resolve(confirmed);
  };
  signal.addEventListener("abort", cancel, { once: true });
}
