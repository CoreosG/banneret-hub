// Banneret Hub: the main orchestrator's tool for the project orchestrator offer
// (docs/hub/prd/PRD-ORCH-thread-header.md, R34 to R39). It raises a card; the person's click designates.
import {
  OrchestratorMcpFailure,
  ProjectId,
  ProjectOrchestratorList,
  ProjectOrchestratorOffer,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";

export const ProjectOrchestratorTool = Tool.make("banneret_project_orchestrator", {
  description:
    "Only the main orchestrator may use this. `offer` raises a card that offers your person a project orchestrator for `projectId`, with the choices Use an existing chat, Create one, Not now and Never for this project. Offer only when a project has become heavy: several agents started there, work spanning days, or pull requests and tests of its own to watch. Never offer for one quick request; the Hub refuses a light project, a project that already has one, one your person said never or not now to, and a second offer while one waits. You cannot designate a chat: only your person's click does, and you cannot answer for them. `list` shows the project orchestrators with their status, running agents and last report, projects offered or declined, and whether one has been quiet long enough to suggest demoting; your person decides Demote or Keep. A project orchestrator reports to you as open items tagged with its project.",
  parameters: Schema.Struct({
    action: Schema.Literals(["offer", "list"]),
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Union([ProjectOrchestratorOffer, ProjectOrchestratorList]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
});
