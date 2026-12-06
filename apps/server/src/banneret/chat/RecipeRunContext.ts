// @effect-diagnostics nodeBuiltinImport:off - read a bounded file inside the recipe's own workspace.
import * as NodeFSP from "node:fs/promises";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodePath from "node:path";
import type { ProjectId, RecipeContext, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { makeMemoryScan } from "../memory/files.ts";
import { readPointer } from "../memory/pointer.ts";
import { grantCreatedMemory } from "../plugins/threadSettings.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { skillCatalog } from "../skills/catalog.ts";

const MAX_REFERENCE_BYTES = 64_000;
const encodeReferences = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
class RecipeReferenceError extends Schema.TaggedError<
  RecipeReferenceError,
  { readonly brand: unique symbol }
>()("RecipeReferenceError", { message: Schema.String }) {}

const secretPathPart = (part: string) =>
  /^(?:\.env|id_)|\.(?:pem|key)$|(?:^|[._-])credentials?(?:[._-]|$)/i.test(part) ||
  [".git", "sensitive", ".netrc", ".npmrc", ".pypirc"].includes(part.toLowerCase());

function within(root: string, file: string) {
  const relative = NodePath.relative(root, file);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(".." + NodePath.sep) &&
    !NodePath.isAbsolute(relative) &&
    !relative.split(NodePath.sep).some(secretPathPart)
  );
}

export async function readRecipeFile(
  root: string,
  name: string,
  scan: ReturnType<typeof makeMemoryScan>,
  platform: NodeJS.Platform,
) {
  const absolute = NodePath.resolve(root, name);
  if (NodePath.isAbsolute(name) || !within(root, absolute))
    throw new Error("Invalid project file.");
  const file = await NodeFSP.realpath(absolute);
  if (!within(root, file)) throw new Error("File is outside the recipe's allowed project paths.");
  const { content, truncated } = await readPointer(root, file, scan, platform);
  if (truncated || content.includes("\0")) throw new Error("File is too large or unreadable.");
  return { name, text: content };
}

export function selectRecipeSkills(
  names: readonly string[],
  catalog: ReadonlyMap<string, { text: string }>,
) {
  const skills: { name: string; text: string }[] = [];
  const notes: string[] = [];
  for (const name of names) {
    const skill = catalog.get(name);
    if (skill) skills.push({ name, text: skill.text });
    else notes.push(`Skipped unavailable skill: ${name}.`);
  }
  return { skills, notes };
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
  const catalog = context.skills.length
    ? (yield* skillCatalog(thread, environment)).skills
    : new Map();
  const { skills, notes } = selectRecipeSkills(context.skills, catalog);
  const files = context.files.length
    ? yield* Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        const projectShell = yield* (yield* ProjectService).getShell(project);
        if (Option.isNone(projectShell))
          return yield* new RecipeReferenceError({ message: "The recipe project is unavailable." });
        return yield* Effect.tryPromise({
          try: async () => {
            const root = await NodeFSP.realpath(projectShell.value.workspaceRoot);
            const files = [];
            for (const name of context.files)
              files.push(await readRecipeFile(root, name, makeMemoryScan(scanner), platform));
            return files;
          },
          catch: () =>
            new RecipeReferenceError({ message: "A selected file is unavailable or unsafe." }),
        });
      })
    : [];
  const references = { skills, files, ...(notes.length ? { notes } : {}) };
  const text = yield* encodeReferences(references);
  if (Buffer.byteLength(text) > MAX_REFERENCE_BYTES || scanner.has({ text })) {
    return yield* new RecipeReferenceError({
      message: "Recipe references are too large or contain a secret.",
    });
  }
  return references;
});
