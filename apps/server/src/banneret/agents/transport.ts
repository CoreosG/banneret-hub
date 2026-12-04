import * as Layer from "effect/Layer";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { scopedThreads } from "../OrchestratorThreadList.ts";
import { scopedMilestoneHub } from "../scopedMilestones.ts";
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
        tools,
        search,
        milestones.pipe(Layer.provide(scopedMilestoneHub)),
        layer(register),
      ),
    ).pipe(Layer.provide(scopedThreads), Layer.merge(pluginRoute));
