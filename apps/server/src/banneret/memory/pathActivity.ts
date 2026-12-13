// oxlint-disable effecttsgo/node-builtin-import -- both Windows and POSIX provider paths are accepted.
import * as NodePath from "node:path";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";

function fileArguments(input: string) {
  const commands = input.match(/(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n;|&"'])+/gu) ?? [];
  return commands.flatMap((command) => {
    const [name, ...args] = (command.match(/"[^"\r\n]+"|'[^'\r\n]+'|[^\s"']+/gu) ?? []).map(
      (token) => token.replace(/^["']|["']$/g, ""),
    );
    if (
      !name ||
      !/^(?:cat|type|get-content|gc|more|less|head|tail|sed|rg|grep|ls|dir|bat)$/i.test(name)
    )
      return [];
    let pattern = /^(?:rg|grep|sed)$/i.test(name);
    let skip = false;
    return args.flatMap((arg) => {
      if (skip) {
        skip = false;
        return [];
      }
      if (
        /^(?:-e|--regexp|-f|--file|-g|--glob|--iglob|-t|--type|--lines|--bytes|-Count|-Tail|-TotalCount|-Encoding)$/i.test(
          arg,
        ) ||
        (/^(?:head|tail)$/i.test(name) && /^-[nc]$/.test(arg))
      ) {
        skip = true;
        if (/^(?:-e|--regexp|-f|--file)$/i.test(arg)) pattern = false;
        return [];
      }
      if (arg.startsWith("-") || /^[<>]+$/.test(arg)) return [];
      if (pattern) {
        pattern = false;
        return [];
      }
      return [arg];
    });
  });
}

export function touchedPaths(event: OrchestrationV2DomainEvent, root: string) {
  if (event.type !== "turn-item.updated" || event.payload.status !== "completed") return [];
  const item = event.payload;
  const fromTool = (input: unknown): string[] => {
    if (!input || typeof input !== "object") return [];
    return Object.entries(input).flatMap(([key, value]) => {
      if (!/^(?:file_?paths?|paths?|file_?names?|files?)$/i.test(key)) return [];
      return (Array.isArray(value) ? value : [value]).filter((path) => typeof path === "string");
    });
  };
  const paths =
    item.type === "file_change"
      ? [item.fileName, ...(item.changes ?? []).map((change) => change.path)]
      : item.type === "dynamic_tool" && !item.toolName?.includes("banneret_memory_")
        ? fromTool(item.input)
        : item.type === "command_execution"
          ? fileArguments(item.input ?? "")
          : [];
  return [
    ...new Set(
      paths.flatMap((path) => {
        if (typeof path !== "string" || !path || /[\x00-\x1f]/u.test(path)) return [];
        const style =
          NodePath.win32.isAbsolute(root) && !NodePath.posix.isAbsolute(root)
            ? NodePath.win32
            : NodePath.posix;
        const input = path.replaceAll("\\", "/");
        if (
          style === NodePath.posix &&
          NodePath.win32.isAbsolute(input) &&
          !NodePath.posix.isAbsolute(input)
        )
          return [];
        const relative = style.relative(root, style.resolve(root, input)).replaceAll("\\", "/");
        return !relative ||
          relative === ".." ||
          relative.startsWith("../") ||
          style.isAbsolute(relative)
          ? []
          : [relative];
      }),
    ),
  ];
}
