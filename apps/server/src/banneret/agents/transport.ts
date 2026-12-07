import * as Layer from "effect/Layer";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import { importLayer } from "../handoffGuard.ts";
import { scopedThreads } from "../OrchestratorThreadList.ts";
import { scopedMilestoneHub } from "../scopedMilestones.ts";
import { scopedScheduledTasks, scopedWorkflows } from "../scopedTasksAndWorkflows.ts";
import { advertiseMemoryOption } from "../memory/creationOption.ts";
import { holdWrite, layer, outsideToolVisibility, pluginRoute, withSkillResources } from "./mcp.ts";

export { advertiseMemoryOption, holdWrite, withSkillResources };

/**
 * Upstream's tool registrations see each caller's own scheduled tasks, workflows and milestones;
 * the Hub's agent tools are registered beside them.
 */
export const withAgentTools =
  (
    transport: typeof McpHttpServer.layerMcpTransport,
    register: typeof McpHttpServer.toolkitRegistration,
  ) =>
  <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
    transport(
      Layer.mergeAll(
        registrations.pipe(
          Layer.provide(
            Layer.mergeAll(scopedScheduledTasks, scopedWorkflows, scopedMilestoneHub, importLayer),
          ),
        ),
        layer(register).pipe(Layer.provide(ToolFailures.layer)),
        outsideToolVisibility,
      ),
    ).pipe(Layer.provide(scopedThreads), Layer.merge(pluginRoute));
