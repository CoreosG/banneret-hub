// @effect-diagnostics nodeBuiltinImport:off - looks for instruction files; reads none of them.
// Banneret Hub: the last way to bring a provider to AGENTS.md, for one the Hub has no profile of, so
// nothing says it reads the file and no setting is known: a note on the chat's first message that
// names the files. It carries their paths, never their text
// (docs/hub/map/skills-and-instructions.md#reaching-a-provider-that-does-not-read-agentsmd).
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { ProviderAdapterV2TurnInput } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
// By path, and only the data: the server executable cannot load zod.
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { isPersonaSession } from "../personas/narrowing.ts";
import { isOutsideThread } from "../sandbox/OutsideThread.ts";

export const needsPointer = (driver: string) => !builtInProfileData.some(({ id }) => id === driver);

const exists = (path: string) => NodeFSP.stat(path).catch(() => undefined);

/**
 * The AGENTS.md files with text from the repository's root down to `folder`, outermost first.
 * Outside a repository, only the one in `folder`.
 */
export async function sharedFiles(folder: string) {
  const up = [NodePath.resolve(folder)];
  let inRepository = false;
  while (!(inRepository = !!(await exists(NodePath.join(up.at(-1)!, ".git"))))) {
    const parent = NodePath.dirname(up.at(-1)!);
    if (parent === up.at(-1)) break;
    up.push(parent);
  }
  const found: Array<{ path: string; bytes: number }> = [];
  for (const each of inRepository ? up.reverse() : up.slice(0, 1)) {
    const path = NodePath.join(each, "AGENTS.md");
    const stat = await exists(path);
    if (stat?.isFile() && stat.size) found.push({ path, bytes: stat.size });
  }
  return found;
}

const note = (paths: ReadonlyArray<string>) =>
  [
    "<banneret_instructions>",
    "This project keeps its instructions in AGENTS.md. Unless you already have their text, read these files and follow them before you start:",
    ...paths.map((path) => `- ${path}`),
    "A folder below can hold its own AGENTS.md: read it before you work there.",
    "</banneret_instructions>",
  ].join("\n");

/** What each provider thread was last told, and on which message, so a retry says it again. */
const told = new Map<string, { signature: string; message: string }>();

/**
 * The turn's message, with the note on it the first time a provider thread needs it and again when
 * the files change. Returns `message` itself when it adds nothing.
 */
export const withPointerNote = Effect.fnUntraced(function* (
  turn: Pick<ProviderAdapterV2TurnInput, "providerThread" | "runtimePolicy"> & {
    readonly run: { readonly threadId: string };
  },
  message: ProviderAdapterV2TurnInput["message"],
) {
  const { providerThread, runtimePolicy } = turn;
  const folder = runtimePolicy.cwd;
  if (
    !needsPointer(providerThread.driver) ||
    !folder ||
    // A chat run outside the workspace sandbox is told nothing about this machine's files, and a
    // persona follows only the files the Hub wrote for it.
    isOutsideThread(turn.run.threadId) ||
    isPersonaSession(turn.run.threadId) ||
    // A slash command runs only when it opens the message.
    message.text.trimStart().startsWith("/")
  )
    return message;
  const paths = (yield* Effect.promise(() => sharedFiles(folder))).map(({ path }) => path);
  if (!paths.length) return message;
  const signature = paths.join("\n");
  const before = told.get(providerThread.id);
  if (before?.signature === signature && before.message !== message.messageId) return message;
  told.delete(providerThread.id);
  told.set(providerThread.id, { signature, message: message.messageId });
  if (told.size > 512) told.delete(told.keys().next().value!);
  return { ...message, text: `${message.text}\n\n${note(paths)}` };
});
