// Fork UI kit: a few changed lines of a file, as they are proposed.

/** Each line starts with "+" (added), "-" (removed) or a space (unchanged). */
export function DiffLines(props: {
  readonly title?: string;
  readonly lines: ReadonlyArray<string>;
}) {
  return (
    <div className="overflow-x-auto rounded-md border font-mono text-xs">
      {props.title === undefined ? null : (
        <div className="border-b bg-muted/40 px-3 py-1.5 text-muted-foreground">{props.title}</div>
      )}
      <pre className="py-1.5">
        {props.lines.map((line, index) => (
          <div
            // A file repeats lines, and the list never reorders.
            // oxlint-disable-next-line react/no-array-index-key
            key={`${index}:${line}`}
            className={
              line.startsWith("+")
                ? "bg-success/10 px-3 text-success-foreground"
                : line.startsWith("-")
                  ? "bg-destructive/10 px-3 text-destructive-foreground"
                  : "px-3"
            }
          >
            {line}
          </div>
        ))}
      </pre>
    </div>
  );
}
