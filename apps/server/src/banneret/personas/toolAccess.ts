// Banneret Hub: which of the Hub's agent tools a persona chat or duty run may use. The MCP server
// itself hides and refuses every other one, so no pre-approval rule or `tool_call` reaches it.
// The list: docs/hub/map/orchestrators.md, "Tools a persona may use".
import { isPersonaChatThread } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpServer } from "effect/ai";

import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { isReadTool, personaChatOffers, personaOfferedTools } from "./turnGate.ts";

/** Showing the person something, and finding a tool. `tool_call` is checked again on its target. */
const ALWAYS: ReadonlySet<string> = new Set(["send_to_user", "tool_search", "tool_call"]);

export const personaToolAllowed = (threadId: string, tool: string) =>
  ALWAYS.has(tool) || (tool.startsWith("banneret_") && personaChatOffers(threadId, tool));

/** A persona thread gets the allowed tools and nothing else: no resources, no prompts. */
export const personaToolVisible = Effect.fnUntraced(function* ({
  method,
  target,
}: {
  method: string;
  target: string;
}) {
  const thread = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext))?.thread;
  if (thread && isPersonaChatThread(thread.threadId))
    return (
      (method === "tools/list" || method === "tools/call") &&
      personaToolAllowed(thread.threadId, target)
    );
  return true;
});

export const personaToolVisibility = McpServer.visibility(personaToolVisible, { global: true });

/**
 * What Claude runs for a persona without asking: showing, finding, and the reads its approved
 * bundle names. Undefined for every other thread. `tool_call` is left to the permission mode.
 */
export const personaPreapproved = (threadId: string): ReadonlyArray<string> | undefined =>
  isPersonaChatThread(threadId)
    ? [
        "send_to_user",
        "tool_search",
        ...personaOfferedTools(threadId).filter(
          (tool) => tool.startsWith("banneret_") && isReadTool(tool),
        ),
      ].map((tool) => `mcp__t3-code__${tool}`)
    : undefined;
