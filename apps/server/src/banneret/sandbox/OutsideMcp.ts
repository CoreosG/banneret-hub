import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import {
  isOutsideThread,
  outsideToolAllowed,
  OUTSIDE_READ_TOOL,
  OUTSIDE_WRITE_TOOL,
} from "./OutsideThread.ts";

// The MCP server checks visibility once for every registration it lists.
export const outsideToolVisible = Effect.fnUntraced(function* ({
  method,
  target,
}: {
  method: string;
  target: string;
}) {
  const thread = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext))?.thread;
  if (thread && isOutsideThread(thread.threadId))
    return (method === "tools/list" || method === "tools/call") && outsideToolAllowed(target);
  return target !== OUTSIDE_READ_TOOL && target !== OUTSIDE_WRITE_TOOL;
});
