// Banneret Hub: the orchestrator's tool for open items (docs/hub/prd/PRD-ORCH-thread-header.md, part E). It
// raises, updates, withdraws and lists items; the person's answer is a Hub RPC, never a tool.
import {
  OpenItem,
  OpenItemEntryInput,
  OpenItemId,
  OpenItemKind,
  OpenItemList,
  OrchestratorMcpFailure,
  ProjectId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";

export const OpenItemTool = Tool.make("banneret_open_item", {
  description:
    "Open items: briefings that wait on your person. Only the main orchestrator or a project orchestrator of your workspace may use them. Report finished results, blockers, decisions that need your person and impact on other projects here; do not stream progress. `create` raises an item: a `title`, a `kind` (answer, approve or decide) and a first briefing from `happened`, `findings`, `options` (at most one with recommended true), `done` (actions already taken) and `links`. A project orchestrator's items carry its project and show to the main orchestrator; the main may name a `project`. When there is news, `update` the item with another briefing entry (a new `options` list replaces the earlier one) instead of asking again. `close` withdraws an item you raised that no longer needs them. `list` shows items (`show`: open by default, closed or all); the main sees its whole workspace, a project orchestrator its own items. You cannot answer, approve or reopen an item: your person does, and their choice arrives in this thread as a message. Exclude secrets.",
  parameters: Schema.Struct({
    action: Schema.Literals(["create", "update", "list", "close"]),
    id: Schema.optional(OpenItemId),
    title: Schema.optional(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200))),
    kind: Schema.optional(OpenItemKind),
    project: Schema.optional(ProjectId),
    show: Schema.optional(Schema.Literals(["open", "closed", "all"])),
    ...OpenItemEntryInput.fields,
  }),
  success: Schema.Union([OpenItem, OpenItemList]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
});
