import * as Layer from "effect/Layer";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import { importLayer } from "../handoffGuard.ts";
import { scopedThreads } from "../agentWorkspaceThreads.ts";
import { scopedMilestoneHub } from "../scopedMilestones.ts";
import { scopedScheduledTasks, scopedWorkflows } from "../scopedTasksAndWorkflows.ts";
import { peerApprovalHandlers, peerApprovalToolkit } from "../peerApproval.ts";
import {
  classifyMcpRegistrations,
  holdWrite,
  layer,
  outsideToolVisibility,
  pluginRoute,
  sensitiveTools,
  withSkillResources,
} from "./mcp.ts";

export { holdWrite, withSkillResources };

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
      classifyMcpRegistrations(
        Layer.mergeAll(
          registrations.pipe(
            Layer.provide(
              Layer.mergeAll(
                scopedScheduledTasks,
                scopedWorkflows,
                scopedMilestoneHub,
                importLayer,
              ),
            ),
          ),
          layer(register).pipe(Layer.provide(ToolFailures.layer)),
          outsideToolVisibility,
          sensitiveTools,
          register(peerApprovalToolkit, peerApprovalHandlers),
        ),
      ),
    ).pipe(Layer.provide(scopedThreads), Layer.merge(pluginRoute));
