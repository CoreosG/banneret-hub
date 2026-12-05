import * as Layer from "effect/Layer";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import { scopedThreads } from "../OrchestratorThreadList.ts";
import { scopedMilestoneHub } from "../scopedMilestones.ts";
import { scopedScheduledTasks, scopedWorkflows } from "../scopedTasksAndWorkflows.ts";
import { holdWrite, layer, pluginRoute, withSkillResources } from "./mcp.ts";

export { holdWrite, withSkillResources };

export const withAgentTools =
  (
    transport: typeof McpHttpServer.layerMcpTransport,
    register: typeof McpHttpServer.toolkitRegistration,
  ) =>
  (
    tools: typeof McpHttpServer.layerTools,
    search: typeof McpHttpServer.layerToolSearch,
    milestones: typeof McpHttpServer.layerMilestoneEvents,
  ) =>
    transport(
      Layer.mergeAll(
        tools.pipe(Layer.provide(Layer.mergeAll(scopedScheduledTasks, scopedWorkflows))),
        search,
        milestones.pipe(Layer.provide(scopedMilestoneHub)),
        layer(register),
      ).pipe(Layer.provide(ToolFailures.layer)),
    ).pipe(Layer.provide(scopedThreads), Layer.merge(pluginRoute));
