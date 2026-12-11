// Banneret Hub: MCP tools that hand back a file's text, matching lines or a diff follow the
// company's file transfer lock, for agents and outside clients alike. Like the app's own reads, they
// refuse the whole result.
import { OrchestratorMcpFailure, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { isCompanyMachine } from "../relay/Enrolment.ts";
import { hostTextAllowed, repositoryTextAllowed } from "./assetFileAccess.ts";

// A failed MCP call keeps its message and drops its code, so the message leads with the code.
const LOCKED_PREFIX = "company_locked: ";

export const lockedMcpResult = (
  detail = "Your company has locked file transfer, so this result cannot be shown.",
) => new OrchestratorMcpFailure({ code: "company_locked", message: `${LOCKED_PREFIX}${detail}` });

/** Whether a failure is this refusal, here or relayed from a linked environment. */
export const isLockedMcpResult = (failure: OrchestratorMcpFailure) =>
  failure.message.startsWith(LOCKED_PREFIX);

/** Fails the tool call with `company_locked` unless `allowed` answers yes. */
export const requireUnlockedText = Effect.fnUntraced(function* <E, R>(
  allowed: Effect.Effect<boolean, E, R>,
) {
  if (!(yield* allowed)) return yield* lockedMcpResult();
});

// History items holding what a tool read or wrote: a diff, a command's output, search hits. What a
// person or an agent wrote is conversation, and stays readable.
const FILE_TEXT_ITEMS: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "file_change",
  "command_execution",
  "file_search",
  "dynamic_tool",
]);

/**
 * Fails a page of thread history that holds file text the lock covers. `folderOf` names a thread's
 * checkout; without one only the company's own lock applies.
 */
export const requireUnlockedHistory = Effect.fnUntraced(function* <T extends string, E, R>(
  rows: ReadonlyArray<{
    readonly sourceThreadId: T;
    readonly item: { readonly type: OrchestrationV2TurnItem["type"] };
  }>,
  folderOf: (threadId: T) => Effect.Effect<string | undefined, E, R>,
) {
  if (!isCompanyMachine()) return;
  const sources = new Set(
    rows.filter((row) => FILE_TEXT_ITEMS.has(row.item.type)).map((row) => row.sourceThreadId),
  );
  for (const threadId of sources) {
    const folder = yield* folderOf(threadId);
    if (!(yield* folder === undefined ? hostTextAllowed : repositoryTextAllowed(folder))) {
      return yield* lockedMcpResult(
        'Your company has locked file transfer, and this page holds file text. view "messages" leaves it out.',
      );
    }
  }
});
