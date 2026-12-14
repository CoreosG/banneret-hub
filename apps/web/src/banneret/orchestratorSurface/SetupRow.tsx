import type { ToolLevel } from "@t3tools/contracts";
import type { ReactNode } from "react";

export const TOOL_LEVELS: ReadonlyArray<readonly [ToolLevel, string]> = [
  ["none", "None"],
  ["read", "Read"],
  ["read_write", "Read and write"],
];

export function SetupRow(props: {
  readonly title: string;
  readonly hint?: ReactNode;
  readonly control: ReactNode;
  readonly id: string;
}) {
  return (
    <div className="grid grid-cols-[fit-content(44%)_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 border-t px-1 py-2 first:border-t-0">
      <label
        htmlFor={props.id}
        className={
          props.control === null
            ? "col-span-2 min-w-0 font-medium text-sm"
            : "min-w-0 font-medium text-sm"
        }
      >
        {props.title}
      </label>
      {props.control !== null && <div className="flex min-w-0 justify-end">{props.control}</div>}
      {props.hint === undefined ? null : (
        <p className="col-span-2 text-muted-foreground text-xs">{props.hint}</p>
      )}
    </div>
  );
}
