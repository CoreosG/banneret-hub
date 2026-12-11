// Banneret Hub: setting a project's workspace without the app (`project workspace`, and
// t3_project_update's `workspace`). docs/hub/map/workspaces-and-enrolment.md.
import * as NodePath from "@effect/platform-node/NodePath";
import {
  type BanneretWorkspace,
  DEFAULT_WORKSPACE_LABEL,
  type EnvironmentId,
  moveProjectFolderClaim,
  OrchestratorMcpFailure,
  type ProjectId,
  uncontestedWorkspaceOwnerOfKeys,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { unavailable } from "../mcp/threadAccess.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { localCliWorkspaceAllowed } from "./localThreadCli.ts";
import { claimKeysOf, ownersByKey } from "./relay/Facts.ts";
import { readProjectWorkspaceIdentity } from "./workspaceThreadListFilter.ts";
import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import * as Workspaces from "./Workspaces.ts";

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** A name or id; `Default` is the built-in workspace, and so is `Personal` unless one has that name. */
const findTarget = Effect.fnUntraced(function* (
  workspaces: ReadonlyArray<BanneretWorkspace>,
  requested: string,
) {
  const wanted = requested.trim().toLowerCase();
  if (wanted === DEFAULT_WORKSPACE_LABEL.toLowerCase()) return null;
  const live = workspaces.filter((workspace) => !workspace.deleted);
  const byId = live.find((workspace) => workspace.id === requested.trim());
  if (byId) return byId;
  const named = live.filter((workspace) => workspace.name.toLowerCase() === wanted);
  if (named.length === 1) return named[0]!;
  if (named.length > 1)
    return yield* refused(
      `More than one workspace is named "${requested}". Use its id: ${named.map((workspace) => workspace.id).join(", ")}.`,
    );
  if (wanted === "personal") return null;
  return yield* refused(
    `There is no workspace "${requested}" on this machine. Choose ${[DEFAULT_WORKSPACE_LABEL, ...live.map((workspace) => workspace.name)].join(", ")}.`,
  );
});

export const moveProjectToWorkspace = Effect.fn("Banneret.moveProjectToWorkspace")(
  function* (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly workspace: string;
    readonly shareWithCompany: boolean;
  }) {
    // The app's own write is person-only wherever any company asks for device confirmation.
    if (yield* resolveWorkspacePolicy("deviceConfirmation", { environmentId: input.environmentId }))
      return yield* refused(
        "A company on this machine asks for device confirmation, so only you can move projects, in the app on a confirmed device.",
      );
    const project = Option.getOrUndefined(yield* (yield* ProjectService).getShell(input.projectId));
    if (project === undefined)
      return yield* refused(`There is no project with id ${input.projectId} on this machine.`);
    if (
      project.legacyScratch ||
      (yield* (yield* ManagedProjectFolders).isScratchProject(project.id))
    )
      return yield* refused('"No project" belongs to no single workspace; move its threads.');
    const workspaces = yield* Workspaces.readForMemory;
    const target = yield* findTarget(workspaces, input.workspace);
    const identified = yield* readProjectWorkspaceIdentity(
      project,
      Option.getOrUndefined(yield* Effect.serviceOption(ProjectEnrichmentService)),
      ownersByKey(workspaces)
        .keys()
        .some((key) => key.startsWith("repo:")),
      yield* ProcessRunner.ProcessRunner,
    );
    if (identified === undefined)
      return yield* refused(
        `Could not read the Git remote of "${project.title}" (${project.workspaceRoot}), so nothing was moved. Check that its remote is a repository address, then try again.`,
      );
    const keys = claimKeysOf(identified, input.environmentId);
    const now = DateTime.formatIso(yield* DateTime.now);
    const move = (stored: ReadonlyArray<BanneretWorkspace>, targetId: string | null) =>
      moveProjectFolderClaim({ workspaces: stored, ...keys, targetId, now });
    const targetId = target?.id ?? null;
    const targetName = target?.name ?? DEFAULT_WORKSPACE_LABEL;
    const ownerName = (stored: ReadonlyArray<BanneretWorkspace>) => {
      const owner = uncontestedWorkspaceOwnerOfKeys(
        ownersByKey(stored),
        keys.repo === undefined ? [keys.folder] : [keys.folder, keys.repo],
      );
      return owner === null ? "unclear" : (owner?.name ?? DEFAULT_WORKSPACE_LABEL);
    };
    const planned = move(workspaces, targetId);
    if (target?.kind === "enterprise" && "changes" in planned && planned.changes.length > 0) {
      if (!input.shareWithCompany)
        return yield* refused(
          `Not moved: ${target.name} is a company workspace, so moving "${project.title}" there shares it with the company. To do that, pass --share-with-company (\`shareWithCompany: true\`).`,
        );
      if (!(yield* localCliWorkspaceAllowed(target)))
        return yield* refused(
          `Could not confirm with ${target.name}'s relay that this machine's person is still a member, so nothing was shared. Check the connection to ${target.name} and try again.`,
        );
    }
    let from = ownerName(workspaces);
    let outcome = planned;
    if ("changes" in planned && planned.changes.length > 0)
      yield* Workspaces.update((stored) => {
        from = ownerName(stored);
        // A workspace deleted meanwhile takes nothing.
        outcome = move(stored, targetId);
        return "changes" in outcome ? [...outcome.changes] : [];
      }, Effect.void);
    if ("blockedBy" in outcome) {
      const names = outcome.blockedBy.map((workspace) => workspace.name).join(" and ");
      const toDefault = targetId !== null && "changes" in move(workspaces, null);
      return yield* refused(
        names.length === 0
          ? `Not moved: "${project.title}" could not be put in ${targetName}. Try again.`
          : `Not moved: ${names} claims this project's repository, so its folder cannot be in ${targetName} on its own.${toDefault ? ` It can move to ${DEFAULT_WORKSPACE_LABEL}.` : ""} To move the whole repository, use Manage workspaces in the app.`,
      );
    }
    return { from, to: targetName, changed: outcome.changes.length > 0 };
  },
  Effect.provide(Layer.merge(NodePath.layer, ProcessRunner.layer)),
  Effect.mapError((error) => (error._tag === "OrchestratorMcpFailure" ? error : unavailable())),
);
