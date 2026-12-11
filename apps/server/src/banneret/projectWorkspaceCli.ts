// Banneret Hub: `project workspace <project> <workspace>`. The running server makes the move, with
// the same rules as t3_project_update's `workspace`.
import { DEFAULT_WORKSPACE_LABEL, ProjectId } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

import { projectLocationFlags } from "../cli/config.ts";
import { reportThreadErrors, resolveProject, withThreadTools } from "../cli/thread.ts";

const Moved = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
  workspaceRoot: Schema.String,
  workspaceMove: Schema.Struct({ from: Schema.String, to: Schema.String, changed: Schema.Boolean }),
});

const describeMove = ({ id, title, workspaceRoot, workspaceMove }: typeof Moved.Type) => {
  const project = `"${title}" (${id}) at ${workspaceRoot}`;
  return workspaceMove.changed
    ? `Moved ${project} from ${workspaceMove.from} to ${workspaceMove.to}.`
    : `${project} is already in ${workspaceMove.to}.`;
};

export const projectWorkspaceCommand = Command.make("workspace", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id, or a path inside the project's folder."),
  ),
  workspace: Argument.String("workspace").pipe(
    Argument.withDescription(`Workspace name or id, or ${DEFAULT_WORKSPACE_LABEL}.`),
  ),
  shareWithCompany: Flag.Boolean("share-with-company").pipe(
    Flag.withDescription("Confirm moving the project into a company workspace, which shares it."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Move a project to a workspace. Needs a running server."),
  Command.withHandler((flags) =>
    withThreadTools(
      { baseDir: flags.baseDir, json: false, clientLabel: "t3 project cli" },
      Effect.fn("cli.project.workspace")(function* (tools) {
        const project = yield* resolveProject(tools, flags.project);
        const moved = yield* tools.call(
          "t3_project_update",
          {
            projectId: project.id,
            workspace: flags.workspace,
            shareWithCompany: flags.shareWithCompany,
          },
          Moved,
        );
        yield* Console.log(describeMove(moved));
      }),
    ).pipe(reportThreadErrors),
  ),
);
