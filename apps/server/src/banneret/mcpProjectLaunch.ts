import * as NodePath from "@effect/platform-node/NodePath";
import { type BanneretWorkspace, OrchestratorMcpFailure, type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { unavailable } from "../mcp/threadAccess.ts";
import { launchThread } from "../orchestration-v2/ThreadMessageIntake.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import {
  localCliLookupFailed,
  localCliWorkspaceAllowed,
  readLocalCliLaunchScope,
} from "./localThreadCli.ts";
import { scratchWorkspaceForMcpLaunch, withScratchWorkspace } from "./scratchCreation.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { readProjectWorkspaceIdentity } from "./workspaceThreadListFilter.ts";
import { readForMemory } from "./Workspaces.ts";

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

/** The workspace a launch into a registered project starts in: null is Default. */
const projectWorkspace = Effect.fnUntraced(function* (
  workspaces: ReadonlyArray<BanneretWorkspace>,
  environmentId: McpInvocationScope["environmentId"],
  projectId: ProjectId,
) {
  const project = Option.getOrUndefined(yield* (yield* ProjectService).getShell(projectId));
  if (project === undefined)
    return yield* refused(`There is no project with id ${projectId} on this machine.`);
  const owners = ownersByKey(workspaces);
  const identified = yield* readProjectWorkspaceIdentity(
    project,
    Option.getOrUndefined(yield* Effect.serviceOption(ProjectEnrichmentService)),
    owners.keys().some((key) => key.startsWith("repo:")),
    // Tells a folder with no remote, which no repository claim can own, from one that cannot be read.
    yield* ProcessRunner.ProcessRunner,
  );
  if (identified === undefined)
    return yield* refused(
      `Could not read the Git remote of "${project.title}" (${project.workspaceRoot}), so the workspace that owns it is unknown. Check that its remote is a repository address, then try again.`,
    );
  const owner = ownerOf(owners, identified, environmentId);
  if (owner === null)
    return yield* refused(
      `The workspace that owns "${project.title}" is unclear: more than one claims it, or a company claims its repository but not this folder. Assign the project to one workspace, in the app or with \`banneret project workspace\`, then try again.`,
    );
  return owner ?? null;
});

export const prepareMcpThreadLaunch = Effect.fnUntraced(function* (
  caller: Parameters<typeof scratchWorkspaceForMcpLaunch>[0],
  scope: Pick<McpInvocationScope, "environmentId" | "thread" | "client">,
  projectId: ProjectId,
) {
  if ((yield* readLocalCliLaunchScope(scope)) === localCliLookupFailed)
    return yield* refused("Local CLI workspace access is unavailable.");
  const workspaceId = yield* scratchWorkspaceForMcpLaunch(
    caller,
    scope.environmentId,
    projectId,
  ).pipe(Effect.mapError(unavailable));
  const targetWorkspace = yield* Effect.gen(function* () {
    if (workspaceId === "personal") return null;
    const workspaces = yield* readForMemory;
    if (workspaceId !== null) {
      const own = workspaces.find(
        (workspace) => workspace.id === workspaceId && !workspace.deleted,
      );
      return own ?? (yield* refused("This thread's workspace is no longer on this machine."));
    }
    if (workspaces.length === 0) return null;
    return yield* projectWorkspace(workspaces, scope.environmentId, projectId);
  }).pipe(
    Effect.provide(Layer.merge(NodePath.layer, ProcessRunner.layer)),
    Effect.mapError((error) => (error._tag === "OrchestratorMcpFailure" ? error : unavailable())),
  );
  if (!(yield* localCliWorkspaceAllowed(targetWorkspace)))
    return yield* refused(
      `Could not confirm with ${targetWorkspace?.name}'s relay that this machine's person is still a member, so nothing can be started in its projects. Check the connection to ${targetWorkspace?.name} and try again.`,
    );
  return {
    workspaceId,
    launchThread: (input: Parameters<typeof launchThread>[0]) =>
      launchThread(input).pipe(withScratchWorkspace(workspaceId)),
  };
});
