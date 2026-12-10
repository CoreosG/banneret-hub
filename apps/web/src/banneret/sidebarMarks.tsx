// Banneret Hub: the sidebar's two marks: an amber count for what needs you, a green dot for unread.

export function NeedsCount({ count, testId }: { count: string; testId: string }) {
  return (
    <span
      data-testid={testId}
      className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-warning px-1 font-bold text-2xs text-black leading-none tabular-nums"
    >
      {count}
    </span>
  );
}

export function UnreadDot({ label }: { label: string }) {
  return (
    <span className="flex shrink-0 items-center">
      <span aria-hidden className="size-1.75 rounded-full bg-success" />
      <span className="sr-only">{label}</span>
    </span>
  );
}
