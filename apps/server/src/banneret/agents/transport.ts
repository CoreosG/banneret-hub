import * as Layer from "effect/Layer";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import { importLayer } from "../handoffGuard.ts";
import { scopedThreads } from "../agentWorkspaceThreads.ts";
import { groupForwarding } from "../threadGroupWorkspaces.ts";
import { scopedMilestoneHub } from "../scopedMilestones.ts";
import { scopedScheduledTasks, scopedWorkflows } from "../scopedTasksAndWorkflows.ts";
import { peerApprovalHandlers, peerApprovalToolkit } from "../peerApproval.ts";
import { personaToolVisibility } from "../personas/toolAccess.ts";
import {
  advertisingServer,
  classifyMcpRegistrations,
  layer,
  outsideToolVisibility,
  pluginRoute,
  sensitiveTools,
  withSkillResources,
} from "./mcp.ts";

export { advertisingServer, withSkillResources };

/**
 * Upstream's tool registrations see each caller's own scheduled tasks, workflows and milestones;
 * the Hub's agent tools are registered beside them.
 */
export const withAgentTools =
  (register: typeof McpHttpServer.toolkitRegistration) =>
  <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
    classifyMcpRegistrations(
      Layer.mergeAll(
        registrations.pipe(
          Layer.provide(
            Layer.mergeAll(
              scopedScheduledTasks,
              scopedWorkflows,
              scopedMilestoneHub,
              importLayer,
              groupForwarding,
            ),
          ),
        ),
        layer(register).pipe(Layer.provide(ToolFailures.layer)),
        outsideToolVisibility,
        personaToolVisibility,
        sensitiveTools,
        register(peerApprovalToolkit, peerApprovalHandlers),
      ),
    ).pipe(Layer.provide(scopedThreads), Layer.merge(pluginRoute));
