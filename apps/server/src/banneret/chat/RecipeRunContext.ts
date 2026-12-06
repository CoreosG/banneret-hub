// @effect-diagnostics nodeBuiltinImport:off - read a bounded file inside the recipe's own workspace.
import * as NodeFSP from "node:fs/promises";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodePath from "node:path";
import type { ProjectId, RecipeContext, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { makeMemoryScan } from "../memory/files.ts";
import { readPointer } from "../memory/pointer.ts";
import { grantCreatedMemory } from "../plugins/threadSettings.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { skillCatalog } from "../skills/catalog.ts";

const MAX_REFERENCE_BYTES = 64_000;

function within(root: string, file: string) {
  const relative = NodePath.relative(root, file);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(".." + NodePath.sep) &&
    !NodePath.isAbsolute(relative) &&
    !relative.split(NodePath.sep).some((part) => part === ".git" || part === "sensitive")
  );
}

async function projectFile(
  root: string,
  name: string,
  scan: ReturnType<typeof makeMemoryScan>,
  platform: NodeJS.Platform,
) {
  const absolute = NodePath.resolve(root, name);
  if (NodePath.isAbsolute(name) || !within(root, absolute))
    throw new Error("Invalid project file.");
  const file = await NodeFSP.realpath(absolute);
  if (!within(root, file)) throw new Error("File is outside the recipe's project.");
  const { content, truncated } = await readPointer(root, file, scan, platform);
  if (truncated || content.includes("\0")) throw new Error("File is too large or unreadable.");
  return { name, text: content };
}

export const loadRecipeRunContext = Effect.fn("RecipeRuns.loadContext")(function* (input: {
  relay: RelayEnrolment;
  thread: ThreadId;
  project: ProjectId;
  context: RecipeContext | undefined;
}) {
  const { relay, thread, project, context } = input;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  yield* grantCreatedMemory({
    created: thread,
    projectId: project,
    requested: context?.memoryBoxes ?? ["chat"],
    environment,
  });
  if (!context?.files.length && !context?.skills.length) return undefined;
  const scanner = yield* relay.secretScanner;
  const skills = context.skills.length
    ? yield* Effect.gen(function* () {
        const { skills } = yield* skillCatalog(thread, environment);
        return yield* Effect.forEach(context.skills, (name) => {
          const skill = skills.get(name);
          return skill
            ? Effect.succeed({ name, text: skill.text })
            : Effect.fail(new Error("A selected skill is unavailable."));
        });
      })
    : [];
  const files = context.files.length
    ? yield* Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        const projectShell = yield* (yield* ProjectService).getShell(project);
        if (Option.isNone(projectShell))
          return yield* Effect.fail(new Error("The recipe project is unavailable."));
        return yield* Effect.tryPromise(async () => {
          const root = await NodeFSP.realpath(projectShell.value.workspaceRoot);
          const files = [];
          for (const name of context.files)
            files.push(await projectFile(root, name, makeMemoryScan(scanner), platform));
          return files;
        });
      })
    : [];
  const references = { skills, files };
  const text = JSON.stringify(references);
  if (Buffer.byteLength(text) > MAX_REFERENCE_BYTES || scanner.has({ text })) {
    return yield* Effect.fail(new Error("Recipe references are too large or contain a secret."));
  }
  return references;
});
