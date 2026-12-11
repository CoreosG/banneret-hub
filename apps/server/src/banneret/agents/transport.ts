import * as Layer from "effect/Layer";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import { overridingCalls } from "../callOverrides.ts";
import { importLayer } from "../handoffGuard.ts";
import { scopedThreads } from "../agentWorkspaceThreads.ts";
import { groupForwarding } from "../threadGroupWorkspaces.ts";
import { scopedMilestoneHub } from "../scopedMilestones.ts";
import { scopedScheduledTasks, scopedWorkflows } from "../scopedTasksAndWorkflows.ts";
import { peerApprovalHandlers, peerApprovalToolkit } from "../peerApproval.ts";
import {
  advertisingServer,
  classifyMcpRegistrations,
  layer,
  outsideToolVisibility,
  personaToolVisibility,
  pluginRoute,
  sensitiveTools,
  withSkillResources,
} from "./mcp.ts";

export { advertisingServer, withSkillResources };

/** Upstream's tools see only each caller's own tasks, workflows, milestones and linked machines. */
export const withUpstreamOverrides = <A, E, R>(registrations: Layer.Layer<A, E, R>) =>
  registrations.pipe(
    Layer.provide(
      overridingCalls(
        Layer.mergeAll(
          scopedScheduledTasks,
          scopedWorkflows,
          scopedMilestoneHub,
          importLayer,
          groupForwarding,
        ),
      ),
    ),
  );

/** Every tool, upstream's and the Hub's, sees only the threads its caller may reach. */
export const withThreadScope = <A, E, R>(registrations: Layer.Layer<A, E, R>) =>
  registrations.pipe(Layer.provide(overridingCalls(scopedThreads)));

/** Upstream's tool registrations under the Hub's overrides, with the Hub's agent tools beside them. */
export const withAgentTools =
  (register: typeof McpHttpServer.toolkitRegistration) =>
  <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
    withThreadScope(
      classifyMcpRegistrations(
        Layer.mergeAll(
          withUpstreamOverrides(registrations),
          layer(register).pipe(Layer.provide(ToolFailures.layer)),
          outsideToolVisibility,
          personaToolVisibility,
          sensitiveTools,
          register(peerApprovalToolkit, peerApprovalHandlers),
        ),
      ),
    ).pipe(Layer.merge(pluginRoute));
