import { TextGenerationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import { scratchFolderRoot } from "../project/ManagedProjectFolders.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { scratchFolderName } from "./scratchFolderCleanup.ts";

/** What the title service treats as "no title yet", so the thread keeps its current one. */
const NO_TITLE = "New thread";
/** The basename a No project title run sees: a plain word, so there is nothing to copy. */
export const NEUTRAL_TITLE_FOLDER = "workspace";

const core = (token: string) =>
  token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
const hexIds = (text: string) =>
  [...text.matchAll(/[0-9a-f]{6,}/gi)]
    .map((match) => match[0].toLowerCase())
    .filter((run) => /\d/.test(run) && /[a-f]/.test(run));

/**
 * Drops words a title CLI copied from where it ran rather than from the conversation: the run
 * folder's name (and its parents' for a temp folder), a No project folder's date and id, temp
 * folder prefixes and hex ids. A word the person wrote is always kept.
 */
export function stripFolderNames(
  title: string,
  input: {
    readonly message: string;
    readonly projectTitle?: string | undefined;
    readonly folderNames: ReadonlyArray<string>;
  },
): string {
  const message = input.message.toLowerCase();
  const slug = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, "-");
  // A folder named for the project, such as "frontend" in "Acme Frontend", is the project's name.
  const project = slug(input.projectTitle ?? "");
  const names = input.folderNames
    .map((name) => name.toLowerCase())
    .filter((name) => name.length > 0 && !project.includes(slug(name)));
  const parts = names.flatMap((name) => {
    if (!scratchFolderName.test(name)) return [];
    const [, date, words] = /^(\d{4}-\d{2}-\d{2})-(.*)$/.exec(name) ?? [];
    return [date, ...(words?.split("-") ?? [])].filter((part) => part !== undefined);
  });
  const leaked = (token: string) => {
    const word = core(token);
    if (word.length === 0) return false;
    if (message.includes(word)) return false;
    return (
      // A short name such as "api" only matches whole, or "rapid" would go too.
      names.some((name) => word === name || (name.length >= 8 && word.includes(name))) ||
      parts.includes(word) ||
      word.includes("t3code-title") ||
      hexIds(word).some((id) => !message.includes(id))
    );
  };
  const kept = title
    .split(/\s+/)
    .filter((token) => token.length > 0 && !leaked(token))
    .join(" ")
    .trim();
  return kept.length > 0 ? kept : NO_TITLE;
}

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * A short label before the first colon of the person's message ("UITEST 1346 W1: reply with OK") is
 * how they tell threads apart, so a title that dropped it gets it back at the front.
 */
export function keepMessageLabel(title: string, message: string): string {
  if (title === NO_TITLE) return title;
  const label = /^\s*([^:\n]{1,40}):/.exec(message)?.[1]?.trim();
  const labelWords = label ? wordsOf(label) : [];
  if (!label || labelWords.length === 0 || label.split(/\s+/).length > 5) return title;
  const head = wordsOf(title).slice(0, labelWords.length);
  return head.join(" ") === labelWords.join(" ") ? title : `${label} ${title}`;
}

/**
 * A title CLI copies its cwd's name into the title. No project folders are named after the first
 * message, so their titles run in a plainly named empty folder. Project threads keep their folder
 * (providers read project config there); every title then loses copied folder names.
 */
export const scratchTitleCwd = Layer.effect(
  TextGeneration.TextGeneration,
  Effect.gen(function* () {
    const generation = yield* TextGeneration.TextGeneration;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = scratchFolderRoot((yield* ServerConfig).baseDir, path);
    const realPath = (target: string) =>
      fs.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));
    const isNoProjectFolder = Effect.fnUntraced(function* (cwd: string) {
      if (!scratchFolderName.test(path.basename(cwd))) return false;
      return (yield* realPath(path.dirname(cwd))) === (yield* realPath(root));
    });
    const neutralFolder = Effect.gen(function* () {
      const parent = yield* fs.makeTempDirectoryScoped();
      const cwd = path.join(parent, NEUTRAL_TITLE_FOLDER);
      yield* fs.makeDirectory(cwd);
      return cwd;
    }).pipe(
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation: "generateThreadTitle",
            detail: "Failed to create title directory",
            cause,
          }),
      ),
    );
    return TextGeneration.TextGeneration.of({
      ...generation,
      generateThreadTitle: Effect.fn("Banneret.generateThreadTitle")(function* (input) {
        const noProject = yield* isNoProjectFolder(input.cwd);
        const cwd = noProject ? yield* neutralFolder : input.cwd;
        const result = yield* generation.generateThreadTitle({ ...input, cwd });
        const folderNames = [
          path.basename(cwd),
          ...(noProject ? [path.basename(path.dirname(cwd)), path.basename(input.cwd)] : []),
        ];
        return {
          ...result,
          title: keepMessageLabel(
            stripFolderNames(result.title, {
              message: input.message,
              projectTitle: input.projectTitle,
              folderNames,
            }),
            input.message,
          ),
        };
      }, Effect.scoped),
    });
  }),
);

export const layer = scratchTitleCwd.pipe(Layer.provide(TextGeneration.layer));
