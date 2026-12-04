export function trackConfirmationAbort(
  signal: AbortSignal | undefined,
  pending: { resolve: (confirmed: boolean) => void },
  cancel: () => void,
): void {
  if (signal === undefined) return;
  const resolve = pending.resolve;
  pending.resolve = (confirmed) => {
    signal.removeEventListener("abort", cancel);
    resolve(confirmed);
  };
  signal.addEventListener("abort", cancel, { once: true });
}
